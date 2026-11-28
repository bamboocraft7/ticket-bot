import {
  ChannelType, EmbedBuilder, type GuildMember, type Interaction, type Message, MessageFlags, PermissionFlagsBits,
  SlashCommandBuilder, type User,
} from 'discord.js';
import type { Trigger, Workflow } from '@prisma/client';
import { z } from 'zod';
import type { BotContext, BotModule, SlashCommand } from '../../core/types.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { Colors, clip, errorEmbed, successEmbed } from '../../lib/embeds.js';
import { canManageRole, memberHasRole, requirePerms } from '../../lib/permissions.js';
import { neutralizeMassMentions, renderTemplate, type TemplateVars } from '../../lib/template.js';
import { parseDuration, formatDuration } from '../../lib/duration.js';
import { parseDateTime } from '../../lib/time.js';
import { isSafeRegex } from '../moderation/automod.js';
import { evaluateAll, nextRun, triggerMatches, type WorkflowAction, type WorkflowCondition, type WorkflowFacts, type WorkflowTrigger } from './engine.js';

const snowflake = z.string().regex(/^\d{17,20}$/);

export const automationConfigSchema = z.object({
  welcome: z.object({
    enabled: z.boolean().default(false),
    channelId: snowflake.nullable().default(null),
    message: z.string().min(1).max(2000).default('Willkommen auf **{server}**, {user}! Du bist Mitglied Nr. {membercount}. 🎉'),
    embed: z.boolean().default(true),
    dm: z.boolean().default(false),
    dmMessage: z.string().min(1).max(2000).default('Willkommen auf {server}! Schau dir die Regeln an.'),
  }).default({}),
  goodbye: z.object({
    enabled: z.boolean().default(false),
    channelId: snowflake.nullable().default(null),
    message: z.string().min(1).max(2000).default('**{user.name}** hat den Server verlassen. 👋'),
    embed: z.boolean().default(false),
  }).default({}),
});
type AutomationConfig = z.infer<typeof automationConfigSchema>;

export const CUSTOM_COMMAND_NAME = /^[a-z0-9_-]{1,32}$/;

function memberVars(member: GuildMember | { user: User; guild: GuildMember['guild']; displayName?: string; id: string }): TemplateVars {
  return {
    user: `<@${member.id}>`, 'user.name': member.displayName ?? member.user.username, 'user.tag': member.user.tag,
    'user.id': member.id, server: member.guild.name, membercount: member.guild.memberCount,
  };
}

async function sendRendered(ctx: BotContext, channelId: string | null, text: string, embed: boolean, mentionUser?: string) {
  if (!channelId) return;
  const ch = await ctx.client.channels.fetch(channelId).catch(() => null);
  if (!ch || ch.isDMBased() || !ch.isTextBased()) return;
  const safe = neutralizeMassMentions(text);
  const allowedMentions = { users: mentionUser ? [mentionUser] : [], roles: [] as string[] };
  if (embed) await ch.send({ embeds: [new EmbedBuilder().setColor(Colors.brand).setDescription(clip(safe, 4000))], allowedMentions, content: mentionUser ? `<@${mentionUser}>` : undefined }).catch(() => {});
  else await ch.send({ content: clip(safe, 2000), allowedMentions }).catch(() => {});
}

// ───────── Caches ─────────
const triggerCache = new Map<string, { list: Trigger[]; at: number }>();
const workflowCache = new Map<string, { list: Workflow[]; at: number }>();
const triggerCooldowns = new Map<string, number>();
export function invalidateAutomationCache(guildId: string) { triggerCache.delete(guildId); workflowCache.delete(guildId); }

async function triggersFor(guildId: string) {
  const hit = triggerCache.get(guildId);
  if (hit && Date.now() - hit.at < 60_000) return hit.list;
  const list = await prisma.trigger.findMany({ where: { guildId, enabled: true } });
  triggerCache.set(guildId, { list, at: Date.now() });
  return list;
}
async function workflowsFor(guildId: string, trigger: WorkflowTrigger) {
  let hit = workflowCache.get(guildId);
  if (!hit || Date.now() - hit.at > 60_000) {
    hit = { list: await prisma.workflow.findMany({ where: { guildId, enabled: true } }), at: Date.now() };
    workflowCache.set(guildId, hit);
  }
  return hit.list.filter((w) => w.trigger === trigger);
}

/** Führt passende Workflows aus. */
async function runWorkflows(ctx: BotContext, trigger: WorkflowTrigger, member: GuildMember | null, facts: WorkflowFacts, extra: { message?: Message; channelId?: string | null; vars: TemplateVars }) {
  const guildId = member?.guild.id ?? extra.message?.guildId;
  if (!guildId) return;
  for (const wf of await workflowsFor(guildId, trigger)) {
    if (!evaluateAll((wf.conditions ?? []) as WorkflowCondition[], facts)) continue;
    await prisma.workflow.update({ where: { id: wf.id }, data: { runs: { increment: 1 } } });
    for (const a of (wf.actions ?? []) as WorkflowAction[]) {
      try {
        const text = (s: string) => neutralizeMassMentions(renderTemplate(s, extra.vars));
        switch (a.type) {
          case 'SEND_MESSAGE': await sendRendered(ctx, a.channelId ?? extra.channelId ?? null, text(a.content), a.embed, member?.id); break;
          case 'SEND_DM': await member?.send(text(a.content)).catch(() => {}); break;
          case 'ADD_ROLE': if (member && canManageRole(member.guild.members.me, a.roleId)) await member.roles.add(a.roleId, `Workflow ${wf.name}`); break;
          case 'REMOVE_ROLE': if (member && canManageRole(member.guild.members.me, a.roleId)) await member.roles.remove(a.roleId, `Workflow ${wf.name}`); break;
          case 'REACT': await extra.message?.react(a.emoji).catch(() => {}); break;
          case 'DELETE_MESSAGE': await extra.message?.delete().catch(() => {}); break;
        }
      } catch (err) {
        ctx.logger.warn({ err, workflow: wf.id }, 'Workflow-Aktion fehlgeschlagen');
      }
    }
  }
}

function factsFor(member: GuildMember | null, extra: Partial<WorkflowFacts> = {}): WorkflowFacts {
  return {
    roles: member ? [...member.roles.cache.keys()] : [],
    accountAgeDays: member ? (Date.now() - member.user.createdTimestamp) / 86400_000 : 0,
    isBot: member?.user.bot ?? false,
    ...extra,
  };
}

// ───────── Commands ─────────

const customcommand: SlashCommand = {
  data: new SlashCommandBuilder().setName('customcommand').setDescription('Eigene Slash-Commands')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('add').setDescription('Befehl erstellen/ändern')
      .addStringOption((o) => o.setName('name').setDescription('Name (a-z, 0-9, _ -)').setRequired(true).setMaxLength(32))
      .addStringOption((o) => o.setName('antwort').setDescription('Antwort – Platzhalter: {user} {server} {channel} {membercount} {uses}').setRequired(true).setMaxLength(2000))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Beschreibung').setMaxLength(100))
      .addBooleanOption((o) => o.setName('embed').setDescription('Als Embed'))
      .addBooleanOption((o) => o.setName('privat').setDescription('Nur für den Ausführenden sichtbar'))
      .addRoleOption((o) => o.setName('benoetigt').setDescription('Nur mit dieser Rolle nutzbar'))
      .addRoleOption((o) => o.setName('vergibt').setDescription('Vergibt diese Rolle')))
    .addSubcommand((s) => s.setName('remove').setDescription('Befehl löschen').addStringOption((o) => o.setName('name').setDescription('Name').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Alle eigenen Befehle'))
    .toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const guildId = i.guildId!;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = await prisma.customCommand.findMany({ where: { guildId }, orderBy: { name: 'asc' } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('⚙️ Eigene Befehle').setDescription(list.map((c) => `\`/${c.name}\` – ${c.description} (${c.uses}× genutzt)`).join('\n') || 'Keine.')], flags: MessageFlags.Ephemeral });
    }
    const name = i.options.getString('name', true).toLowerCase();
    if (sub === 'remove') {
      const del = await prisma.customCommand.deleteMany({ where: { guildId, name } });
      if (del.count) await ctx.syncGuildCommands(guildId);
      return i.reply({ embeds: [del.count ? successEmbed(`\`/${name}\` gelöscht.`) : errorEmbed('Nicht gefunden.')], flags: MessageFlags.Ephemeral });
    }
    if (!CUSTOM_COMMAND_NAME.test(name)) return i.reply({ embeds: [errorEmbed('Ungültiger Name: nur a-z, 0-9, _ und -, max. 32 Zeichen.')], flags: MessageFlags.Ephemeral });
    if (ctx.builtinCommandNames().includes(name)) return i.reply({ embeds: [errorEmbed('Dieser Name ist für einen eingebauten Befehl reserviert.')], flags: MessageFlags.Ephemeral });
    const count = await prisma.customCommand.count({ where: { guildId } });
    if (count >= 50 && !(await prisma.customCommand.findUnique({ where: { guildId_name: { guildId, name } } }))) return i.reply({ embeds: [errorEmbed('Maximal 50 eigene Befehle.')], flags: MessageFlags.Ephemeral });
    const addRole = i.options.getRole('vergibt');
    if (addRole && !canManageRole(i.guild!.members.me, addRole.id)) return i.reply({ embeds: [errorEmbed('Die Rolle kann ich nicht vergeben.')], flags: MessageFlags.Ephemeral });
    await ensureGuild(guildId);
    const data = {
      description: i.options.getString('beschreibung') ?? 'Eigener Befehl', response: i.options.getString('antwort', true),
      embed: i.options.getBoolean('embed') ?? false, ephemeral: i.options.getBoolean('privat') ?? false,
      requiredRoleId: i.options.getRole('benoetigt')?.id ?? null, addRoleId: addRole?.id ?? null,
    };
    await prisma.customCommand.upsert({ where: { guildId_name: { guildId, name } }, create: { guildId, name, ...data }, update: data });
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await ctx.syncGuildCommands(guildId);
    return i.editReply({ embeds: [successEmbed(`\`/${name}\` ist jetzt verfügbar.`)] });
  },
};

const trigger: SlashCommand = {
  data: new SlashCommandBuilder().setName('trigger').setDescription('Automatische Reaktionen auf Nachrichten')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('add').setDescription('Trigger anlegen')
      .addStringOption((o) => o.setName('muster').setDescription('Text oder Regex').setRequired(true).setMaxLength(200))
      .addStringOption((o) => o.setName('antwort').setDescription('Antwort (optional)').setMaxLength(2000))
      .addStringOption((o) => o.setName('typ').setDescription('Vergleich').addChoices(
        { name: 'Enthält', value: 'CONTAINS' }, { name: 'Exakt', value: 'EXACT' }, { name: 'Beginnt mit', value: 'STARTS_WITH' }, { name: 'Endet mit', value: 'ENDS_WITH' }, { name: 'Regex', value: 'REGEX' }))
      .addStringOption((o) => o.setName('reaktion').setDescription('Emoji-Reaktion'))
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle vergeben'))
      .addBooleanOption((o) => o.setName('loeschen').setDescription('Auslösende Nachricht löschen'))
      .addIntegerOption((o) => o.setName('cooldown').setDescription('Sekunden pro Kanal').setMinValue(0).setMaxValue(86400)))
    .addSubcommand((s) => s.setName('remove').setDescription('Trigger löschen').addStringOption((o) => o.setName('id').setDescription('Trigger').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Alle Trigger'))
    .toJSON(),
  async autocomplete(i) {
    const list = await prisma.trigger.findMany({ where: { guildId: i.guildId!, pattern: { contains: i.options.getFocused(), mode: 'insensitive' } }, take: 25 });
    await i.respond(list.map((t) => ({ name: `${t.matchType}: ${t.pattern}`.slice(0, 100), value: t.id })));
  },
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const guildId = i.guildId!;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = await prisma.trigger.findMany({ where: { guildId } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('🔁 Trigger').setDescription(clip(list.map((t) => `${t.enabled ? '🟢' : '🔴'} \`${t.matchType}\` **${t.pattern}**${t.response ? ` → ${clip(t.response, 60)}` : ''}${t.reactEmoji ? ` ${t.reactEmoji}` : ''}`).join('\n') || 'Keine.', 4000))], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'remove') {
      const del = await prisma.trigger.deleteMany({ where: { guildId, id: i.options.getString('id', true) } });
      invalidateAutomationCache(guildId);
      return i.reply({ embeds: [del.count ? successEmbed('Trigger gelöscht.') : errorEmbed('Nicht gefunden.')], flags: MessageFlags.Ephemeral });
    }
    const pattern = i.options.getString('muster', true);
    const matchType = (i.options.getString('typ') ?? 'CONTAINS') as Trigger['matchType'];
    if (matchType === 'REGEX' && !isSafeRegex(pattern)) return i.reply({ embeds: [errorEmbed('Regex ungültig oder potenziell gefährlich (verschachtelte Quantoren, Rückverweise).')], flags: MessageFlags.Ephemeral });
    const response = i.options.getString('antwort'), react = i.options.getString('reaktion'), role = i.options.getRole('rolle');
    if (!response && !react && !role && !i.options.getBoolean('loeschen')) return i.reply({ embeds: [errorEmbed('Mindestens eine Aktion angeben (Antwort, Reaktion, Rolle oder Löschen).')], flags: MessageFlags.Ephemeral });
    if (role && !canManageRole(i.guild!.members.me, role.id)) return i.reply({ embeds: [errorEmbed('Die Rolle kann ich nicht vergeben.')], flags: MessageFlags.Ephemeral });
    await ensureGuild(guildId);
    await prisma.trigger.create({ data: { guildId, pattern, matchType, response, reactEmoji: react, addRoleId: role?.id ?? null, deleteMessage: i.options.getBoolean('loeschen') ?? false, cooldownSeconds: i.options.getInteger('cooldown') ?? 10 } });
    invalidateAutomationCache(guildId);
    return i.reply({ embeds: [successEmbed(`Trigger für **${pattern}** angelegt.`)], flags: MessageFlags.Ephemeral });
  },
};

const schedule: SlashCommand = {
  data: new SlashCommandBuilder().setName('schedule').setDescription('Geplante & wiederkehrende Nachrichten / Ankündigungen')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('add').setDescription('Nachricht planen')
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption((o) => o.setName('nachricht').setDescription('Text').setRequired(true).setMaxLength(2000))
      .addStringOption((o) => o.setName('intervall').setDescription('z. B. 30m, 6h, 1d – leer = einmalig'))
      .addStringOption((o) => o.setName('start').setDescription('Erster Termin, z. B. "morgen 09:00" – leer = sofort/nach Intervall'))
      .addBooleanOption((o) => o.setName('embed').setDescription('Als Embed')))
    .addSubcommand((s) => s.setName('remove').setDescription('Geplante Nachricht löschen').addStringOption((o) => o.setName('id').setDescription('Eintrag').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Alle geplanten Nachrichten'))
    .toJSON(),
  async autocomplete(i) {
    const list = await prisma.scheduledMessage.findMany({ where: { guildId: i.guildId! }, take: 25 });
    await i.respond(list.map((m) => ({ name: clip(`${m.intervalMinutes ? `alle ${formatDuration(m.intervalMinutes * 60)}` : 'einmalig'}: ${m.content}`, 100), value: m.id })));
  },
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const guildId = i.guildId!;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = await prisma.scheduledMessage.findMany({ where: { guildId }, orderBy: { nextRunAt: 'asc' } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('⏰ Geplante Nachrichten').setDescription(clip(list.map((m) => `${m.enabled ? '🟢' : '🔴'} <#${m.channelId}> – ${m.intervalMinutes ? `alle ${formatDuration(m.intervalMinutes * 60)}` : 'einmalig'}, nächster Lauf <t:${Math.floor(m.nextRunAt.getTime() / 1000)}:R>\n└ ${clip(m.content, 80)}`).join('\n') || 'Keine.', 4000))], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'remove') {
      const del = await prisma.scheduledMessage.deleteMany({ where: { guildId, id: i.options.getString('id', true) } });
      return i.reply({ embeds: [del.count ? successEmbed('Gelöscht.') : errorEmbed('Nicht gefunden.')], flags: MessageFlags.Ephemeral });
    }
    const intRaw = i.options.getString('intervall');
    const interval = intRaw ? parseDuration(intRaw) : 0;
    if (intRaw && (!interval || interval < 300)) return i.reply({ embeds: [errorEmbed('Intervall ungültig (mindestens 5 Minuten).')], flags: MessageFlags.Ephemeral });
    const startRaw = i.options.getString('start');
    const tz = await ctx.settings.guildTimezone(guildId);
    const start = startRaw ? parseDateTime(startRaw, tz) : null;
    if (startRaw && !start) return i.reply({ embeds: [errorEmbed('Startzeit nicht erkannt.')], flags: MessageFlags.Ephemeral });
    const first = start?.toJSDate() ?? new Date(Date.now() + (interval ? interval * 1000 : 0));
    await ensureGuild(guildId);
    await prisma.scheduledMessage.create({ data: { guildId, channelId: i.options.getChannel('kanal', true).id, content: i.options.getString('nachricht', true), embed: i.options.getBoolean('embed') ?? false, intervalMinutes: interval ? Math.round(interval / 60) : 0, nextRunAt: first } });
    return i.reply({ embeds: [successEmbed(`Geplant – erster Lauf <t:${Math.floor(first.getTime() / 1000)}:F>${interval ? `, danach alle ${formatDuration(interval)}` : ''}.`)], flags: MessageFlags.Ephemeral });
  },
};

const announce: SlashCommand = {
  data: new SlashCommandBuilder().setName('announce').setDescription('Ankündigung senden')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption((o) => o.setName('text').setDescription('Text (\\n für Zeilenumbruch)').setRequired(true).setMaxLength(3500))
    .addStringOption((o) => o.setName('titel').setDescription('Titel').setMaxLength(200))
    .addRoleOption((o) => o.setName('ping').setDescription('Rolle erwähnen'))
    .addStringOption((o) => o.setName('farbe').setDescription('Hex-Farbe, z. B. #7c5cff')).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageMessages))) return;
    const ch = i.options.getChannel('kanal', true);
    const channel = await ctx.client.channels.fetch(ch.id);
    if (!channel || channel.isDMBased() || !channel.isTextBased()) return i.reply({ embeds: [errorEmbed('Kanal ungültig.')], flags: MessageFlags.Ephemeral });
    const color = i.options.getString('farbe');
    const e = new EmbedBuilder().setColor(color && /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : Colors.brand)
      .setDescription(neutralizeMassMentions(i.options.getString('text', true).replace(/\\n/g, '\n'))).setTimestamp()
      .setFooter({ text: `Angekündigt von ${i.user.username}` });
    const title = i.options.getString('titel'); if (title) e.setTitle(title);
    const role = i.options.getRole('ping');
    const canPing = role && (role.mentionable || i.memberPermissions?.has(PermissionFlagsBits.MentionEveryone));
    await channel.send({ content: canPing ? `<@&${role.id}>` : undefined, embeds: [e], allowedMentions: { roles: canPing ? [role.id] : [] } });
    return i.reply({ embeds: [successEmbed('Ankündigung gesendet.')], flags: MessageFlags.Ephemeral });
  },
};

const greet: SlashCommand = {
  data: new SlashCommandBuilder().setName('greet').setDescription('Begrüßungs- und Abschiedsnachrichten')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('welcome').setDescription('Begrüßung einrichten')
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('nachricht').setDescription('{user} {user.name} {server} {membercount}').setMaxLength(2000))
      .addBooleanOption((o) => o.setName('embed').setDescription('Als Embed'))
      .addStringOption((o) => o.setName('dm').setDescription('Zusätzliche Privatnachricht (leer = keine)').setMaxLength(2000)))
    .addSubcommand((s) => s.setName('goodbye').setDescription('Abschied einrichten')
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('nachricht').setDescription('{user.name} {server} {membercount}').setMaxLength(2000)))
    .addSubcommand((s) => s.setName('disable').setDescription('Deaktivieren').addStringOption((o) => o.setName('art').setDescription('Was').setRequired(true).addChoices({ name: 'Begrüßung', value: 'welcome' }, { name: 'Abschied', value: 'goodbye' })))
    .addSubcommand((s) => s.setName('test').setDescription('Vorschau mit dir als neuem Mitglied'))
    .toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const guildId = i.guildId!;
    const cfg = await ctx.settings.config<AutomationConfig>(guildId, 'automation');
    const sub = i.options.getSubcommand();
    if (sub === 'test') {
      const member = await i.guild!.members.fetch(i.user.id);
      await sendRendered(ctx, cfg.welcome.channelId ?? i.channelId, renderTemplate(cfg.welcome.message, memberVars(member)), cfg.welcome.embed, member.id);
      return i.reply({ embeds: [successEmbed('Vorschau gesendet.')], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'disable') {
      const art = i.options.getString('art', true) as 'welcome' | 'goodbye';
      await ctx.settings.updateConfig(guildId, 'automation', { [art]: { ...cfg[art], enabled: false } });
      return i.reply({ embeds: [successEmbed('Deaktiviert.')], flags: MessageFlags.Ephemeral });
    }
    const channelId = i.options.getChannel('kanal', true).id;
    const message = i.options.getString('nachricht');
    if (sub === 'welcome') {
      const dm = i.options.getString('dm');
      await ctx.settings.updateConfig(guildId, 'automation', { welcome: { ...cfg.welcome, enabled: true, channelId, ...(message ? { message } : {}), embed: i.options.getBoolean('embed') ?? cfg.welcome.embed, dm: !!dm, ...(dm ? { dmMessage: dm } : {}) } });
    } else {
      await ctx.settings.updateConfig(guildId, 'automation', { goodbye: { ...cfg.goodbye, enabled: true, channelId, ...(message ? { message } : {}) } });
    }
    return i.reply({ embeds: [successEmbed(`${sub === 'welcome' ? 'Begrüßung' : 'Abschied'} aktiv in <#${channelId}>.`)], flags: MessageFlags.Ephemeral });
  },
};

const workflow: SlashCommand = {
  data: new SlashCommandBuilder().setName('workflow').setDescription('Wenn-Dann-Automatisierungen (Erstellung im Dashboard)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('list').setDescription('Alle Workflows'))
    .addSubcommand((s) => s.setName('toggle').setDescription('An/aus').addStringOption((o) => o.setName('id').setDescription('Workflow').setRequired(true).setAutocomplete(true)))
    .toJSON(),
  async autocomplete(i) {
    const list = await prisma.workflow.findMany({ where: { guildId: i.guildId!, name: { contains: i.options.getFocused(), mode: 'insensitive' } }, take: 25 });
    await i.respond(list.map((w) => ({ name: `${w.enabled ? '🟢' : '🔴'} ${w.name} (${w.trigger})`.slice(0, 100), value: w.id })));
  },
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    if (i.options.getSubcommand() === 'list') {
      const list = await prisma.workflow.findMany({ where: { guildId: i.guildId! } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('🤖 Workflows').setDescription(list.map((w) => `${w.enabled ? '🟢' : '🔴'} **${w.name}** – ${w.trigger}, ${(w.conditions as unknown[]).length} Bedingungen, ${(w.actions as unknown[]).length} Aktionen • ${w.runs}× ausgeführt`).join('\n') || 'Keine. Erstelle Workflows im Dashboard.')], flags: MessageFlags.Ephemeral });
    }
    const wf = await prisma.workflow.findFirst({ where: { id: i.options.getString('id', true), guildId: i.guildId! } });
    if (!wf) return i.reply({ embeds: [errorEmbed('Nicht gefunden.')], flags: MessageFlags.Ephemeral });
    await prisma.workflow.update({ where: { id: wf.id }, data: { enabled: !wf.enabled } });
    invalidateAutomationCache(i.guildId!);
    return i.reply({ embeds: [successEmbed(`**${wf.name}** ist jetzt ${wf.enabled ? 'aus' : 'an'}.`)], flags: MessageFlags.Ephemeral });
  },
};

/** Ausführung benutzerdefinierter Slash-Commands. */
export async function handleCustomCommand(ctx: BotContext, i: Interaction): Promise<boolean> {
  if (!i.isChatInputCommand() || !i.inGuild()) return false;
  const cmd = await prisma.customCommand.findUnique({ where: { guildId_name: { guildId: i.guildId, name: i.commandName } } });
  if (!cmd) return false;
  if (!(await ctx.settings.isEnabled(i.guildId, 'automation'))) {
    await i.reply({ embeds: [errorEmbed('Das Automatisierungs-Modul ist deaktiviert.')], flags: MessageFlags.Ephemeral });
    return true;
  }
  if (cmd.requiredRoleId && !memberHasRole(i.member, cmd.requiredRoleId)) {
    await i.reply({ embeds: [errorEmbed(`Dafür brauchst du <@&${cmd.requiredRoleId}>.`)], flags: MessageFlags.Ephemeral });
    return true;
  }
  const updated = await prisma.customCommand.update({ where: { id: cmd.id }, data: { uses: { increment: 1 } } });
  const text = neutralizeMassMentions(renderTemplate(cmd.response, {
    user: `<@${i.user.id}>`, 'user.name': i.user.globalName ?? i.user.username, 'user.id': i.user.id,
    server: i.guild?.name ?? '', channel: `<#${i.channelId}>`, membercount: i.guild?.memberCount ?? 0, uses: updated.uses,
  }));
  const payload = cmd.embed ? { embeds: [new EmbedBuilder().setColor(Colors.brand).setDescription(clip(text, 4000))] } : { content: clip(text, 2000) };
  await i.reply({ ...payload, flags: cmd.ephemeral ? MessageFlags.Ephemeral : undefined, allowedMentions: { users: [i.user.id] } });
  if (cmd.addRoleId && i.guild) {
    const member = await i.guild.members.fetch(i.user.id).catch(() => null);
    if (member && canManageRole(i.guild.members.me, cmd.addRoleId)) await member.roles.add(cmd.addRoleId, `Befehl /${cmd.name}`).catch(() => {});
  }
  return true;
}

export const automationModule: BotModule<AutomationConfig> = {
  name: 'automation',
  displayName: 'Automatisierung',
  description: 'Eigene Befehle, Trigger, geplante Nachrichten, Begrüßungen und Wenn-Dann-Workflows.',
  toggleable: true,
  defaultEnabled: true,
  configSchema: automationConfigSchema,
  commands: [customcommand, trigger, schedule, announce, greet, workflow],
  events: {
    async messageCreate(ctx, msg) {
      if (!msg.inGuild() || msg.author.bot || msg.webhookId) return;
      const member = msg.member;
      // Trigger
      for (const t of await triggersFor(msg.guildId)) {
        if (t.channelIds.length && !t.channelIds.includes(msg.channelId)) continue;
        if (!triggerMatches(t.pattern, t.matchType, msg.content, t.caseSensitive)) continue;
        const cdKey = `${t.id}:${msg.channelId}`;
        if ((triggerCooldowns.get(cdKey) ?? 0) > Date.now()) continue;
        triggerCooldowns.set(cdKey, Date.now() + t.cooldownSeconds * 1000);
        if (t.response) {
          const text = neutralizeMassMentions(renderTemplate(t.response, { user: `<@${msg.author.id}>`, 'user.name': member?.displayName ?? msg.author.username, server: msg.guild.name, channel: `<#${msg.channelId}>` }));
          await msg.channel.send({ content: clip(text, 2000), allowedMentions: { users: [msg.author.id] } }).catch(() => {});
        }
        if (t.reactEmoji) await msg.react(t.reactEmoji).catch(() => {});
        if (t.addRoleId && member && canManageRole(msg.guild.members.me, t.addRoleId)) await member.roles.add(t.addRoleId, 'Trigger').catch(() => {});
        if (t.deleteMessage) await msg.delete().catch(() => {});
        break;
      }
      // Workflows
      await runWorkflows(ctx, 'MESSAGE', member, factsFor(member, { channelId: msg.channelId, content: msg.content }), {
        message: msg, channelId: msg.channelId, vars: { ...(member ? memberVars(member) : {}), channel: `<#${msg.channelId}>` },
      });
    },
    async guildMemberAdd(ctx, member) {
      const cfg = await ctx.settings.config<AutomationConfig>(member.guild.id, 'automation');
      if (cfg.welcome.enabled && !member.user.bot) {
        await sendRendered(ctx, cfg.welcome.channelId, renderTemplate(cfg.welcome.message, memberVars(member)), cfg.welcome.embed, member.id);
        if (cfg.welcome.dm) await member.send(neutralizeMassMentions(renderTemplate(cfg.welcome.dmMessage, memberVars(member)))).catch(() => {});
      }
      await runWorkflows(ctx, 'MEMBER_JOIN', member, factsFor(member), { vars: memberVars(member) });
    },
    async guildMemberRemove(ctx, member) {
      const cfg = await ctx.settings.config<AutomationConfig>(member.guild.id, 'automation');
      if (cfg.goodbye.enabled && member.user && !member.user.bot) {
        const vars = memberVars(member as GuildMember);
        await sendRendered(ctx, cfg.goodbye.channelId, renderTemplate(cfg.goodbye.message, vars), cfg.goodbye.embed);
      }
      if (!member.partial) await runWorkflows(ctx, 'MEMBER_LEAVE', member, factsFor(member), { vars: memberVars(member) });
    },
    async messageReactionAdd(ctx, reaction, user) {
      if (user.bot || !reaction.message.guild) return;
      const member = await reaction.message.guild.members.fetch(user.id).catch(() => null);
      if (!member) return;
      const emoji = reaction.emoji.id ? `<${reaction.emoji.animated ? 'a' : ''}:${reaction.emoji.name}:${reaction.emoji.id}>` : reaction.emoji.name;
      await runWorkflows(ctx, 'REACTION_ADD', member, factsFor(member, { channelId: reaction.message.channelId, emoji }), {
        channelId: reaction.message.channelId, vars: memberVars(member),
      });
    },
  },
  async onReady(ctx) {
    // Level-Up-Ereignisse aus dem Level-Modul
    ctx.bus.on('levelUp', async (e: { guildId: string; userId: string; level: number; channelId: string | null }) => {
      try {
        if (!(await ctx.settings.isEnabled(e.guildId, 'automation'))) return;
        const guild = ctx.client.guilds.cache.get(e.guildId);
        const member = await guild?.members.fetch(e.userId).catch(() => null);
        if (!member) return;
        await runWorkflows(ctx, 'LEVEL_UP', member, factsFor(member, { level: e.level, channelId: e.channelId }), { channelId: e.channelId, vars: { ...memberVars(member), level: e.level } });
      } catch (err) {
        ctx.logger.warn({ err }, 'Level-Up-Workflow fehlgeschlagen');
      }
    });
    // Benutzerdefinierte Befehle in allen Servern registrieren (gestaffelt wegen Rate-Limits)
    const guildIds = (await prisma.customCommand.findMany({ distinct: ['guildId'], select: { guildId: true } })).map((g) => g.guildId);
    for (const gid of guildIds) {
      if (!ctx.client.guilds.cache.has(gid)) continue;
      await ctx.syncGuildCommands(gid).catch((err) => ctx.logger.warn({ err, gid }, 'Custom-Commands nicht registriert'));
      await new Promise((r) => setTimeout(r, 1000));
    }
  },
  tasks: [{
    name: 'scheduled-messages',
    intervalMs: 30_000,
    async run(ctx) {
      const now = new Date();
      const due = await prisma.scheduledMessage.findMany({ where: { enabled: true, nextRunAt: { lte: now } }, take: 50 });
      for (const m of due) {
        // erst Termin fortschreiben → nie doppelt senden
        if (m.intervalMinutes > 0) await prisma.scheduledMessage.update({ where: { id: m.id }, data: { lastRunAt: now, nextRunAt: nextRun(m.nextRunAt, m.intervalMinutes, now) } });
        else await prisma.scheduledMessage.update({ where: { id: m.id }, data: { lastRunAt: now, enabled: false } });
        if (!ctx.client.guilds.cache.has(m.guildId) || !(await ctx.settings.isEnabled(m.guildId, 'automation'))) continue;
        const guild = ctx.client.guilds.cache.get(m.guildId)!;
        await sendRendered(ctx, m.channelId, renderTemplate(m.content, { server: guild.name, membercount: guild.memberCount }), m.embed);
      }
    },
  }],
};
