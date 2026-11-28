import {
  ChannelType, type ChatInputCommandInteraction, EmbedBuilder, GuildVerificationLevel, type GuildMember, type Message,
  MessageFlags, OverwriteType, PermissionFlagsBits, SlashCommandBuilder, type TextChannel,
} from 'discord.js';
import type { AutomodRule } from '@prisma/client';
import { z } from 'zod';
import type { BotContext, BotModule, SlashCommand } from '../../core/types.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { Colors, clip, errorEmbed, successEmbed, warnEmbed } from '../../lib/embeds.js';
import { hierarchyError, requireBotPerms, requirePerms } from '../../lib/permissions.js';
import { formatDuration, parseDuration } from '../../lib/duration.js';
import { DEFAULT_BADWORDS, JoinTracker, SpamTracker, runDetector, type DetectorType } from './automod.js';
import {
  CASE_LABEL, activeWarnCount, caseEmbed, createCase, moderationStats, notifyUser, processExpirations, sendToChannel,
  warnMember, type ModerationConfig,
} from './service.js';

const snowflake = z.string().regex(/^\d{17,20}$/);

export const moderationConfigSchema = z.object({
  modLogChannelId: snowflake.nullable().default(null),
  messageLogChannelId: snowflake.nullable().default(null),
  memberLogChannelId: snowflake.nullable().default(null),
  dmOnAction: z.boolean().default(true),
  warnExpiryDays: z.number().int().min(0).max(3650).default(0),
  escalation: z.array(z.object({
    warns: z.number().int().min(1).max(100),
    action: z.enum(['TIMEOUT', 'KICK', 'BAN']),
    durationSec: z.number().int().min(0).max(28 * 86400).default(3600),
  })).max(10).default([{ warns: 3, action: 'TIMEOUT', durationSec: 3600 }, { warns: 5, action: 'KICK', durationSec: 0 }]),
  raid: z.object({
    enabled: z.boolean().default(true),
    joinThreshold: z.number().int().min(3).max(500).default(10),
    windowSeconds: z.number().int().min(2).max(600).default(10),
    action: z.enum(['NONE', 'KICK', 'TIMEOUT', 'BAN']).default('KICK'),
    lockdownMinutes: z.number().int().min(1).max(1440).default(10),
    alertChannelId: snowflake.nullable().default(null),
    raiseVerification: z.boolean().default(true),
  }).default({}),
  antiBot: z.object({
    enabled: z.boolean().default(true),
    allowedBotIds: z.array(snowflake).max(100).default([]),
    minAccountAgeDays: z.number().int().min(0).max(365).default(0),
    action: z.enum(['KICK', 'BAN']).default('KICK'),
  }).default({}),
});

export const AUTOMOD_TYPES: DetectorType[] = ['SPAM', 'FLOOD', 'LINKS', 'INVITES', 'BADWORDS', 'CAPS', 'MENTIONS', 'EMOJIS', 'ZALGO', 'CUSTOM_REGEX', 'KEYWORDS'];

// ───────── AutoMod-Regel-Cache ─────────
const ruleCache = new Map<string, { rules: AutomodRule[]; at: number }>();
export function invalidateAutomodCache(guildId: string) { ruleCache.delete(guildId); }
async function rulesFor(guildId: string) {
  const hit = ruleCache.get(guildId);
  if (hit && Date.now() - hit.at < 60_000) return hit.rules;
  const rules = await prisma.automodRule.findMany({ where: { guildId, enabled: true }, orderBy: { createdAt: 'asc' } });
  ruleCache.set(guildId, { rules, at: Date.now() });
  return rules;
}

const tracker = new SpamTracker(60_000);
const joins = new JoinTracker();
const lockdowns = new Map<string, { until: number; previousLevel: GuildVerificationLevel | null }>();

export const DEFAULT_RULES: { name: string; type: DetectorType; config: object; actions: AutomodRule['actions']; timeoutSeconds?: number }[] = [
  { name: 'Spam-Schutz', type: 'SPAM', config: { maxMessages: 6, perSeconds: 5 }, actions: ['DELETE', 'TIMEOUT'], timeoutSeconds: 300 },
  { name: 'Flood-Schutz', type: 'FLOOD', config: { maxDuplicates: 3, maxLines: 20, maxRepeatedChars: 20 }, actions: ['DELETE', 'WARN'] },
  { name: 'Einladungen', type: 'INVITES', config: { allowedCodes: [] }, actions: ['DELETE', 'WARN'] },
  { name: 'Schimpfwörter', type: 'BADWORDS', config: { words: DEFAULT_BADWORDS }, actions: ['DELETE', 'WARN'] },
  { name: 'Massen-Erwähnungen', type: 'MENTIONS', config: { max: 6, blockEveryone: true }, actions: ['DELETE', 'TIMEOUT'], timeoutSeconds: 600 },
  { name: 'Großbuchstaben', type: 'CAPS', config: { minLength: 15, maxPercent: 75 }, actions: ['DELETE'] },
  { name: 'Zalgo', type: 'ZALGO', config: {}, actions: ['DELETE'] },
];

async function applyAutomod(ctx: BotContext, msg: Message<true>, member: GuildMember, rule: AutomodRule, reason: string) {
  const botId = ctx.client.user!.id;
  const fullReason = `AutoMod: ${reason}`;
  let created = false;
  for (const action of rule.actions) {
    switch (action) {
      case 'DELETE':
        await msg.delete().catch(() => {});
        break;
      case 'WARN':
        await warnMember(ctx, member, botId, fullReason, { automod: true, ruleName: rule.name });
        created = true;
        break;
      case 'TIMEOUT':
        if (member.moderatable) {
          await member.timeout(rule.timeoutSeconds * 1000, fullReason).catch(() => {});
          await createCase(ctx, { guildId: msg.guildId, type: 'TIMEOUT', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason: fullReason, durationSec: rule.timeoutSeconds, automod: true, ruleName: rule.name });
          created = true;
        }
        break;
      case 'KICK':
        if (member.kickable) {
          await notifyUser(ctx, msg.guild, member, 'KICK', fullReason);
          await member.kick(fullReason).catch(() => {});
          await createCase(ctx, { guildId: msg.guildId, type: 'KICK', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason: fullReason, automod: true, ruleName: rule.name });
          created = true;
        }
        break;
      case 'BAN':
        if (member.bannable) {
          await notifyUser(ctx, msg.guild, member, 'BAN', fullReason);
          await member.ban({ reason: fullReason, deleteMessageSeconds: 3600 }).catch(() => {});
          await createCase(ctx, { guildId: msg.guildId, type: 'BAN', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason: fullReason, automod: true, ruleName: rule.name });
          created = true;
        }
        break;
      case 'LOG':
        break;
    }
  }
  if (!created) {
    await createCase(ctx, { guildId: msg.guildId, type: 'AUTOMOD', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason: `${fullReason}\nNachricht: ${clip(msg.content, 500)}`, automod: true, ruleName: rule.name });
  }
}

// ───────── Commands ─────────

function reasonOf(i: ChatInputCommandInteraction) {
  return i.options.getString('grund') ?? 'Kein Grund angegeben';
}

async function targetMember(i: ChatInputCommandInteraction, requireMember = true): Promise<GuildMember | null | undefined> {
  const user = i.options.getUser('user', true);
  const member = await i.guild!.members.fetch(user.id).catch(() => null);
  if (!member) {
    if (requireMember) await i.reply({ embeds: [errorEmbed('Dieser Benutzer ist nicht auf dem Server.')], flags: MessageFlags.Ephemeral });
    return requireMember ? undefined : null;
  }
  const mod = await i.guild!.members.fetch(i.user.id);
  const err = hierarchyError(mod, member);
  if (err) { await i.reply({ embeds: [errorEmbed(err)], flags: MessageFlags.Ephemeral }); return undefined; }
  return member;
}

const userOpt = (s: any, desc = 'Benutzer') => s.addUserOption((o: any) => o.setName('user').setDescription(desc).setRequired(true));
const reasonOpt = (s: any) => s.addStringOption((o: any) => o.setName('grund').setDescription('Grund').setMaxLength(1000));

const ban: SlashCommand = {
  data: reasonOpt(userOpt(new SlashCommandBuilder().setName('ban').setDescription('Benutzer bannen (optional temporär)')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)))
    .addStringOption((o: any) => o.setName('dauer').setDescription('z. B. 7d für Tempban'))
    .addIntegerOption((o: any) => o.setName('nachrichten_loeschen').setDescription('Nachrichten der letzten X Tage löschen').setMinValue(0).setMaxValue(7))
    .toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.BanMembers)) || !(await requireBotPerms(i, PermissionFlagsBits.BanMembers))) return;
    const member = await targetMember(i, false);
    if (member === undefined) return;
    const user = i.options.getUser('user', true);
    const durRaw = i.options.getString('dauer');
    const dur = durRaw ? parseDuration(durRaw) : null;
    if (durRaw && !dur) return i.reply({ embeds: [errorEmbed('Ungültige Dauer. Beispiele: `1h`, `7d`, `2w`.')], flags: MessageFlags.Ephemeral });
    if (member && !member.bannable) return i.reply({ embeds: [errorEmbed('Ich kann diesen Benutzer nicht bannen.')], flags: MessageFlags.Ephemeral });
    const reason = reasonOf(i);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (member) await notifyUser(ctx, i.guild!, member, dur ? 'TEMPBAN' : 'BAN', reason, dur);
    await i.guild!.bans.create(user.id, { reason: `${i.user.tag}: ${reason}`, deleteMessageSeconds: (i.options.getInteger('nachrichten_loeschen') ?? 0) * 86400 });
    const c = await createCase(ctx, { guildId: i.guildId!, type: dur ? 'TEMPBAN' : 'BAN', user: { id: user.id, tag: user.tag }, moderatorId: i.user.id, reason, durationSec: dur });
    await i.editReply({ embeds: [successEmbed(`**${user.tag}** wurde ${dur ? `für ${formatDuration(dur)} ` : ''}gebannt. (Fall #${c.caseNumber})`)] });
  },
};

const unban: SlashCommand = {
  data: reasonOpt(new SlashCommandBuilder().setName('unban').setDescription('Bann aufheben')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addStringOption((o) => o.setName('user_id').setDescription('Benutzer-ID').setRequired(true))).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.BanMembers)) || !(await requireBotPerms(i, PermissionFlagsBits.BanMembers))) return;
    const id = i.options.getString('user_id', true).replace(/\D/g, '');
    const ban = await i.guild!.bans.fetch(id).catch(() => null);
    if (!ban) return i.reply({ embeds: [errorEmbed('Dieser Benutzer ist nicht gebannt.')], flags: MessageFlags.Ephemeral });
    const reason = reasonOf(i);
    await i.guild!.bans.remove(id, `${i.user.tag}: ${reason}`);
    await prisma.modCase.updateMany({ where: { guildId: i.guildId!, userId: id, type: { in: ['BAN', 'TEMPBAN'] }, active: true }, data: { active: false } });
    const c = await createCase(ctx, { guildId: i.guildId!, type: 'UNBAN', user: { id, tag: ban.user.tag }, moderatorId: i.user.id, reason });
    return i.reply({ embeds: [successEmbed(`**${ban.user.tag}** wurde entbannt. (Fall #${c.caseNumber})`)], flags: MessageFlags.Ephemeral });
  },
};

const kick: SlashCommand = {
  data: reasonOpt(userOpt(new SlashCommandBuilder().setName('kick').setDescription('Benutzer kicken')
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers))).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.KickMembers)) || !(await requireBotPerms(i, PermissionFlagsBits.KickMembers))) return;
    const member = await targetMember(i);
    if (!member) return;
    if (!member.kickable) return i.reply({ embeds: [errorEmbed('Ich kann diesen Benutzer nicht kicken.')], flags: MessageFlags.Ephemeral });
    const reason = reasonOf(i);
    await notifyUser(ctx, i.guild!, member, 'KICK', reason);
    await member.kick(`${i.user.tag}: ${reason}`);
    const c = await createCase(ctx, { guildId: i.guildId!, type: 'KICK', user: { id: member.id, tag: member.user.tag }, moderatorId: i.user.id, reason });
    return i.reply({ embeds: [successEmbed(`**${member.user.tag}** wurde gekickt. (Fall #${c.caseNumber})`)], flags: MessageFlags.Ephemeral });
  },
};

const softban: SlashCommand = {
  data: reasonOpt(userOpt(new SlashCommandBuilder().setName('softban').setDescription('Bannen + sofort entbannen (löscht Nachrichten)')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers))).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.BanMembers)) || !(await requireBotPerms(i, PermissionFlagsBits.BanMembers))) return;
    const member = await targetMember(i);
    if (!member) return;
    if (!member.bannable) return i.reply({ embeds: [errorEmbed('Ich kann diesen Benutzer nicht bannen.')], flags: MessageFlags.Ephemeral });
    const reason = reasonOf(i);
    await notifyUser(ctx, i.guild!, member, 'SOFTBAN', reason);
    await member.ban({ reason: `Softban ${i.user.tag}: ${reason}`, deleteMessageSeconds: 7 * 86400 });
    await i.guild!.bans.remove(member.id, 'Softban – automatische Entbannung');
    const c = await createCase(ctx, { guildId: i.guildId!, type: 'SOFTBAN', user: { id: member.id, tag: member.user.tag }, moderatorId: i.user.id, reason });
    return i.reply({ embeds: [successEmbed(`**${member.user.tag}** wurde gesoftbannt. (Fall #${c.caseNumber})`)], flags: MessageFlags.Ephemeral });
  },
};

const timeout: SlashCommand = {
  data: reasonOpt(userOpt(new SlashCommandBuilder().setName('timeout').setDescription('Benutzer stummschalten (Timeout)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers))
    .addStringOption((o: any) => o.setName('dauer').setDescription('z. B. 10m, 1h, 1d (max. 28d)').setRequired(true))).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers)) || !(await requireBotPerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const member = await targetMember(i);
    if (!member) return;
    const dur = parseDuration(i.options.getString('dauer', true));
    if (!dur || dur > 28 * 86400) return i.reply({ embeds: [errorEmbed('Dauer ungültig (max. 28 Tage).')], flags: MessageFlags.Ephemeral });
    if (!member.moderatable) return i.reply({ embeds: [errorEmbed('Ich kann diesen Benutzer nicht stummschalten.')], flags: MessageFlags.Ephemeral });
    const reason = reasonOf(i);
    await member.timeout(dur * 1000, `${i.user.tag}: ${reason}`);
    await notifyUser(ctx, i.guild!, member, 'TIMEOUT', reason, dur);
    const c = await createCase(ctx, { guildId: i.guildId!, type: 'TIMEOUT', user: { id: member.id, tag: member.user.tag }, moderatorId: i.user.id, reason, durationSec: dur });
    return i.reply({ embeds: [successEmbed(`**${member.user.tag}** ist für ${formatDuration(dur)} stumm. (Fall #${c.caseNumber})`)], flags: MessageFlags.Ephemeral });
  },
};

const untimeout: SlashCommand = {
  data: reasonOpt(userOpt(new SlashCommandBuilder().setName('untimeout').setDescription('Timeout aufheben')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers))).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const member = await targetMember(i);
    if (!member) return;
    if (!member.isCommunicationDisabled()) return i.reply({ embeds: [errorEmbed('Dieser Benutzer hat keinen Timeout.')], flags: MessageFlags.Ephemeral });
    const reason = reasonOf(i);
    await member.timeout(null, `${i.user.tag}: ${reason}`);
    await prisma.modCase.updateMany({ where: { guildId: i.guildId!, userId: member.id, type: 'TIMEOUT', active: true }, data: { active: false } });
    const c = await createCase(ctx, { guildId: i.guildId!, type: 'UNTIMEOUT', user: { id: member.id, tag: member.user.tag }, moderatorId: i.user.id, reason });
    return i.reply({ embeds: [successEmbed(`Timeout von **${member.user.tag}** aufgehoben. (Fall #${c.caseNumber})`)], flags: MessageFlags.Ephemeral });
  },
};

const warn: SlashCommand = {
  data: new SlashCommandBuilder().setName('warn').setDescription('Benutzer verwarnen')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Benutzer').setRequired(true))
    .addStringOption((o) => o.setName('grund').setDescription('Grund').setRequired(true).setMaxLength(1000)).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const member = await targetMember(i);
    if (!member) return;
    const res = await warnMember(ctx, member, i.user.id, reasonOf(i));
    const extra = res.escalated ? `\n⚡ Eskalation ausgelöst: **${res.escalated.action}**` : '';
    return i.reply({ embeds: [successEmbed(`**${member.user.tag}** verwarnt (${res.count} aktive Verwarnungen). Fall #${res.case.caseNumber}${extra}`)], flags: MessageFlags.Ephemeral });
  },
};

const warnings: SlashCommand = {
  data: new SlashCommandBuilder().setName('warnings').setDescription('Moderationshistorie eines Benutzers')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Benutzer').setRequired(true)).toJSON(),
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const user = i.options.getUser('user', true);
    const cases = await prisma.modCase.findMany({ where: { guildId: i.guildId!, userId: user.id }, orderBy: { createdAt: 'desc' }, take: 25 });
    const activeWarns = await activeWarnCount(i.guildId!, user.id);
    const e = new EmbedBuilder().setColor(Colors.warn).setTitle(`Historie von ${user.tag}`)
      .setThumbnail(user.displayAvatarURL())
      .setDescription(cases.length ? cases.map((c) => `\`#${c.caseNumber}\` **${CASE_LABEL[c.type]}**${c.active && c.type === 'WARN' ? '' : c.type === 'WARN' ? ' ~~(inaktiv)~~' : ''} – <t:${Math.floor(c.createdAt.getTime() / 1000)}:d>\n└ ${clip(c.reason, 120)}`).join('\n') : 'Keine Einträge.')
      .setFooter({ text: `${activeWarns} aktive Verwarnung(en) • ${cases.length} Fälle angezeigt` });
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  },
};

const delwarn: SlashCommand = {
  data: new SlashCommandBuilder().setName('delwarn').setDescription('Verwarnung entfernen')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addIntegerOption((o) => o.setName('fall').setDescription('Fallnummer').setRequired(true).setMinValue(1)).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const n = i.options.getInteger('fall', true);
    const c = await prisma.modCase.findUnique({ where: { guildId_caseNumber: { guildId: i.guildId!, caseNumber: n } } });
    if (!c || c.type !== 'WARN') return i.reply({ embeds: [errorEmbed('Keine Verwarnung mit dieser Nummer.')], flags: MessageFlags.Ephemeral });
    await prisma.modCase.update({ where: { id: c.id }, data: { active: false } });
    await createCase(ctx, { guildId: i.guildId!, type: 'NOTE', user: { id: c.userId, tag: c.userTag }, moderatorId: i.user.id, reason: `Verwarnung #${n} entfernt` });
    return i.reply({ embeds: [successEmbed(`Verwarnung #${n} wurde deaktiviert.`)], flags: MessageFlags.Ephemeral });
  },
};

const note: SlashCommand = {
  data: new SlashCommandBuilder().setName('note').setDescription('Interne Notiz zu einem Benutzer')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Benutzer').setRequired(true))
    .addStringOption((o) => o.setName('text').setDescription('Notiz').setRequired(true).setMaxLength(1000)).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const user = i.options.getUser('user', true);
    const c = await createCase(ctx, { guildId: i.guildId!, type: 'NOTE', user: { id: user.id, tag: user.tag }, moderatorId: i.user.id, reason: i.options.getString('text', true) });
    return i.reply({ embeds: [successEmbed(`Notiz gespeichert (Fall #${c.caseNumber}).`)], flags: MessageFlags.Ephemeral });
  },
};

const purge: SlashCommand = {
  data: new SlashCommandBuilder().setName('purge').setDescription('Nachrichten löschen')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addIntegerOption((o) => o.setName('anzahl').setDescription('Wie viele (max. 100)').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption((o) => o.setName('user').setDescription('Nur von diesem Benutzer'))
    .addStringOption((o) => o.setName('enthält').setDescription('Nur Nachrichten mit diesem Text'))
    .addBooleanOption((o) => o.setName('bots').setDescription('Nur Bot-Nachrichten')).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageMessages)) || !(await requireBotPerms(i, PermissionFlagsBits.ManageMessages))) return;
    const ch = i.channel;
    if (!ch || ch.isDMBased() || !('bulkDelete' in ch)) return i.reply({ embeds: [errorEmbed('Hier nicht möglich.')], flags: MessageFlags.Ephemeral });
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const amount = i.options.getInteger('anzahl', true);
    const user = i.options.getUser('user');
    const contains = i.options.getString('enthält')?.toLowerCase();
    const botsOnly = i.options.getBoolean('bots') ?? false;
    const fetched = await ch.messages.fetch({ limit: 100 });
    const cutoff = Date.now() - 14 * 86400_000 + 60_000; // Discord: Bulk-Delete nur < 14 Tage
    const toDelete = [...fetched.values()].filter((m) => m.createdTimestamp > cutoff && !m.pinned
      && (!user || m.author.id === user.id) && (!botsOnly || m.author.bot) && (!contains || m.content.toLowerCase().includes(contains)))
      .slice(0, amount);
    const deleted = await (ch as TextChannel).bulkDelete(toDelete, true);
    await createCase(ctx, { guildId: i.guildId!, type: 'PURGE', user: { id: user?.id ?? i.channelId, tag: user ? user.tag : `#${(ch as TextChannel).name}` }, moderatorId: i.user.id, reason: `${deleted.size} Nachrichten in <#${i.channelId}> gelöscht` });
    return i.editReply({ embeds: [successEmbed(`${deleted.size} Nachrichten gelöscht.`)] });
  },
};

const caseCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('case').setDescription('Moderationsfälle')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((s) => s.setName('show').setDescription('Fall anzeigen').addIntegerOption((o) => o.setName('nummer').setDescription('Fallnummer').setRequired(true)))
    .addSubcommand((s) => s.setName('reason').setDescription('Grund ändern')
      .addIntegerOption((o) => o.setName('nummer').setDescription('Fallnummer').setRequired(true))
      .addStringOption((o) => o.setName('grund').setDescription('Neuer Grund').setRequired(true).setMaxLength(1000))).toJSON(),
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const n = i.options.getInteger('nummer', true);
    const c = await prisma.modCase.findUnique({ where: { guildId_caseNumber: { guildId: i.guildId!, caseNumber: n } } });
    if (!c) return i.reply({ embeds: [errorEmbed('Fall nicht gefunden.')], flags: MessageFlags.Ephemeral });
    if (i.options.getSubcommand() === 'reason') {
      const updated = await prisma.modCase.update({ where: { id: c.id }, data: { reason: i.options.getString('grund', true) } });
      return i.reply({ embeds: [caseEmbed(updated)], flags: MessageFlags.Ephemeral });
    }
    return i.reply({ embeds: [caseEmbed(c)], flags: MessageFlags.Ephemeral });
  },
};

const lockCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('lock').setDescription('Kanal sperren/entsperren')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addBooleanOption((o) => o.setName('sperren').setDescription('true = sperren, false = entsperren').setRequired(true))
    .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').addChannelTypes(ChannelType.GuildText))
    .addStringOption((o) => o.setName('grund').setDescription('Grund')).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageChannels)) || !(await requireBotPerms(i, PermissionFlagsBits.ManageChannels))) return;
    const ch = (i.options.getChannel('kanal') ?? i.channel) as TextChannel;
    const lock = i.options.getBoolean('sperren', true);
    await ch.permissionOverwrites.edit(i.guild!.roles.everyone, { SendMessages: lock ? false : null }, { reason: reasonOf(i), type: OverwriteType.Role });
    await createCase(ctx, { guildId: i.guildId!, type: 'NOTE', user: { id: ch.id, tag: `#${ch.name}` }, moderatorId: i.user.id, reason: `Kanal ${lock ? 'gesperrt' : 'entsperrt'}: ${reasonOf(i)}` });
    if (lock) await ch.send({ embeds: [warnEmbed(`Dieser Kanal wurde gesperrt. ${reasonOf(i)}`)] }).catch(() => {});
    return i.reply({ embeds: [successEmbed(`${ch} wurde ${lock ? 'gesperrt' : 'entsperrt'}.`)], flags: MessageFlags.Ephemeral });
  },
};

const slowmode: SlashCommand = {
  data: new SlashCommandBuilder().setName('slowmode').setDescription('Slowmode setzen')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addIntegerOption((o) => o.setName('sekunden').setDescription('0 = aus, max 21600').setRequired(true).setMinValue(0).setMaxValue(21600)).toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageChannels))) return;
    const ch = i.channel as TextChannel;
    const s = i.options.getInteger('sekunden', true);
    await ch.setRateLimitPerUser(s, `Slowmode von ${i.user.tag}`);
    await createCase(ctx, { guildId: i.guildId!, type: 'NOTE', user: { id: ch.id, tag: `#${ch.name}` }, moderatorId: i.user.id, reason: `Slowmode auf ${s}s gesetzt` });
    return i.reply({ embeds: [successEmbed(`Slowmode: ${s}s`)], flags: MessageFlags.Ephemeral });
  },
};

const modstats: SlashCommand = {
  data: new SlashCommandBuilder().setName('modstats').setDescription('Moderationsstatistik (30 Tage)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).toJSON(),
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ModerateMembers))) return;
    const s = await moderationStats(i.guildId!, 30);
    const types = Object.entries(s.byType).map(([t, n]) => `**${CASE_LABEL[t as keyof typeof CASE_LABEL]}:** ${n}`).join('\n') || '—';
    const mods = s.topModerators.map((m, idx) => `${idx + 1}. <@${m.moderatorId}> – ${m.count}`).join('\n') || '—';
    const automod = s.perDay.reduce((a, d) => a + d.automod, 0);
    return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('📊 Moderationsstatistik (30 Tage)')
      .addFields({ name: 'Nach Typ', value: types, inline: true }, { name: 'Top-Moderatoren', value: mods, inline: true },
        { name: 'AutoMod-Aktionen', value: String(automod), inline: true }, { name: 'Fälle gesamt', value: String(s.total), inline: true })], flags: MessageFlags.Ephemeral });
  },
};

const automodCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('automod').setDescription('AutoMod verwalten')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('setup').setDescription('Empfohlene Standardregeln anlegen'))
    .addSubcommand((s) => s.setName('list').setDescription('Alle Regeln anzeigen'))
    .addSubcommand((s) => s.setName('toggle').setDescription('Regel an/aus')
      .addStringOption((o) => o.setName('regel').setDescription('Regel').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('words').setDescription('Eigene Wortliste-Regel anlegen')
      .addStringOption((o) => o.setName('name').setDescription('Regelname').setRequired(true).setMaxLength(60))
      .addStringOption((o) => o.setName('woerter').setDescription('kommagetrennt').setRequired(true).setMaxLength(1500)))
    .toJSON(),
  async autocomplete(i) {
    const rules = await prisma.automodRule.findMany({ where: { guildId: i.guildId!, name: { contains: i.options.getFocused(), mode: 'insensitive' } }, take: 25 });
    await i.respond(rules.map((r) => ({ name: `${r.enabled ? '🟢' : '🔴'} ${r.name} (${r.type})`, value: r.id })));
  },
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const guildId = i.guildId!;
    const sub = i.options.getSubcommand();
    if (sub === 'setup') {
      await ensureGuild(guildId);
      const existing = await prisma.automodRule.findMany({ where: { guildId }, select: { type: true } });
      const have = new Set(existing.map((r) => r.type));
      const toCreate = DEFAULT_RULES.filter((r) => !have.has(r.type));
      for (const r of toCreate) await prisma.automodRule.create({ data: { guildId, name: r.name, type: r.type, config: r.config, actions: r.actions, timeoutSeconds: r.timeoutSeconds ?? 300 } });
      invalidateAutomodCache(guildId);
      return i.reply({ embeds: [successEmbed(`${toCreate.length} Regeln angelegt. Feinabstimmung im Dashboard.`)], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'list') {
      const rules = await prisma.automodRule.findMany({ where: { guildId }, orderBy: { createdAt: 'asc' } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('🛡️ AutoMod-Regeln')
        .setDescription(rules.map((r) => `${r.enabled ? '🟢' : '🔴'} **${r.name}** \`${r.type}\` → ${r.actions.join(', ')}`).join('\n') || 'Keine Regeln. Nutze `/automod setup`.')], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'toggle') {
      const r = await prisma.automodRule.findFirst({ where: { id: i.options.getString('regel', true), guildId } });
      if (!r) return i.reply({ embeds: [errorEmbed('Regel nicht gefunden.')], flags: MessageFlags.Ephemeral });
      await prisma.automodRule.update({ where: { id: r.id }, data: { enabled: !r.enabled } });
      invalidateAutomodCache(guildId);
      return i.reply({ embeds: [successEmbed(`**${r.name}** ist jetzt ${r.enabled ? 'aus' : 'an'}.`)], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'words') {
      await ensureGuild(guildId);
      const words = i.options.getString('woerter', true).split(',').map((w) => w.trim()).filter(Boolean).slice(0, 200);
      await prisma.automodRule.create({ data: { guildId, name: i.options.getString('name', true), type: 'KEYWORDS', config: { words }, actions: ['DELETE', 'WARN'] } });
      invalidateAutomodCache(guildId);
      return i.reply({ embeds: [successEmbed(`Regel mit ${words.length} Wörtern angelegt.`)], flags: MessageFlags.Ephemeral });
    }
  },
};

// ───────── Raid / Anti-Bot ─────────

async function startLockdown(ctx: BotContext, member: GuildMember, cfg: ModerationConfig, count: number) {
  const guild = member.guild;
  if (lockdowns.has(guild.id)) return;
  let previous: GuildVerificationLevel | null = null;
  if (cfg.raid.raiseVerification && guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild) && guild.verificationLevel < GuildVerificationLevel.High) {
    previous = guild.verificationLevel;
    await guild.setVerificationLevel(GuildVerificationLevel.High, 'Raid-Schutz').catch(() => { previous = null; });
  }
  lockdowns.set(guild.id, { until: Date.now() + cfg.raid.lockdownMinutes * 60_000, previousLevel: previous });
  const alert = new EmbedBuilder().setColor(Colors.error).setTitle('🚨 Raid erkannt')
    .setDescription(`${count} Beitritte in ${cfg.raid.windowSeconds}s. Raid-Modus für ${cfg.raid.lockdownMinutes} Minuten aktiv.\nMaßnahme für neue Mitglieder: **${cfg.raid.action}**`);
  await sendToChannel(ctx, cfg.raid.alertChannelId ?? cfg.modLogChannelId, { embeds: [alert] });
  await createCase(ctx, { guildId: guild.id, type: 'NOTE', user: { id: guild.id, tag: 'Server' }, moderatorId: ctx.client.user!.id, reason: `Raid-Modus aktiviert (${count} Joins)`, automod: true });
  ctx.bus.publish(guild.id, 'moderation:raid', { active: true });
}

async function raidAction(ctx: BotContext, member: GuildMember, cfg: ModerationConfig) {
  const botId = ctx.client.user!.id;
  const reason = 'Raid-Schutz: Beitritt während Raid-Modus';
  if (cfg.raid.action === 'KICK' && member.kickable) {
    await member.kick(reason).catch(() => {});
    await createCase(ctx, { guildId: member.guild.id, type: 'KICK', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason, automod: true, ruleName: 'Raid-Schutz' });
  } else if (cfg.raid.action === 'BAN' && member.bannable) {
    await member.ban({ reason }).catch(() => {});
    await createCase(ctx, { guildId: member.guild.id, type: 'BAN', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason, automod: true, ruleName: 'Raid-Schutz' });
  } else if (cfg.raid.action === 'TIMEOUT' && member.moderatable) {
    await member.timeout(cfg.raid.lockdownMinutes * 60_000, reason).catch(() => {});
    await createCase(ctx, { guildId: member.guild.id, type: 'TIMEOUT', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason, durationSec: cfg.raid.lockdownMinutes * 60, automod: true, ruleName: 'Raid-Schutz' });
  }
}

export function isRaidActive(guildId: string) {
  const l = lockdowns.get(guildId);
  return !!l && l.until > Date.now();
}

export const moderationModule: BotModule<z.infer<typeof moderationConfigSchema>> = {
  name: 'moderation',
  displayName: 'Moderation',
  description: 'Ban/Kick/Timeout, Warnsystem, AutoMod, Raid- & Bot-Schutz, Logs und Statistiken.',
  toggleable: true,
  defaultEnabled: true,
  configSchema: moderationConfigSchema,
  commands: [ban, unban, kick, softban, timeout, untimeout, warn, warnings, delwarn, note, purge, caseCmd, lockCmd, slowmode, modstats, automodCmd],
  events: {
    async messageCreate(ctx, msg) {
      if (!msg.inGuild() || msg.author.bot || msg.webhookId || msg.system) return;
      const member = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null));
      if (!member) return;
      // Moderatoren & Admins sind generell ausgenommen
      if (member.permissions.has(PermissionFlagsBits.ManageMessages) || member.id === msg.guild.ownerId) return;
      const rules = await rulesFor(msg.guildId);
      if (!rules.length) return;
      const input = {
        content: msg.content, authorId: msg.author.id, channelId: msg.channelId,
        mentionCount: msg.mentions.users.size + msg.mentions.roles.size,
        mentionsEveryone: msg.mentions.everyone, timestamp: msg.createdTimestamp,
      };
      tracker.record(msg.guildId, input);
      const roleIds = [...member.roles.cache.keys()];
      const parentId = msg.channel.isThread() ? msg.channel.parentId : null;
      for (const rule of rules) {
        if (rule.exemptChannels.includes(msg.channelId) || (parentId && rule.exemptChannels.includes(parentId))) continue;
        if (rule.exemptRoles.some((r) => roleIds.includes(r))) continue;
        const res = runDetector(rule.type as DetectorType, input, (rule.config ?? {}) as Record<string, any>, tracker, msg.guildId);
        if (res.hit) {
          if (rule.type === 'SPAM' || rule.type === 'FLOOD') tracker.clear(msg.guildId, msg.author.id);
          await applyAutomod(ctx, msg, member, rule, res.reason ?? rule.name);
          break; // eine Regel pro Nachricht
        }
      }
    },
    async messageDelete(ctx, msg) {
      if (!msg.guildId || msg.author?.bot) return;
      const cfg = await ctx.settings.config<ModerationConfig>(msg.guildId, 'moderation');
      if (!cfg.messageLogChannelId || msg.channelId === cfg.messageLogChannelId) return;
      const e = new EmbedBuilder().setColor(Colors.error).setTitle('🗑️ Nachricht gelöscht')
        .setDescription(clip(msg.content || '*(kein Text oder nicht im Cache)*', 3500))
        .addFields({ name: 'Autor', value: msg.author ? `<@${msg.author.id}> (${msg.author.tag})` : 'Unbekannt', inline: true }, { name: 'Kanal', value: `<#${msg.channelId}>`, inline: true })
        .setTimestamp();
      if (msg.attachments?.size) e.addFields({ name: 'Anhänge', value: clip([...msg.attachments.values()].map((a) => a.name).join(', '), 1000) });
      await sendToChannel(ctx, cfg.messageLogChannelId, { embeds: [e], allowedMentions: { parse: [] } });
    },
    async messageDeleteBulk(ctx, msgs, channel) {
      const cfg = await ctx.settings.config<ModerationConfig>(channel.guildId, 'moderation');
      await sendToChannel(ctx, cfg.messageLogChannelId, { embeds: [new EmbedBuilder().setColor(Colors.error).setDescription(`🗑️ **${msgs.size}** Nachrichten in <#${channel.id}> gelöscht`).setTimestamp()] });
    },
    async messageUpdate(ctx, before, after) {
      if (!after.guildId || after.author?.bot || before.content === after.content || before.content == null) return;
      const cfg = await ctx.settings.config<ModerationConfig>(after.guildId, 'moderation');
      if (!cfg.messageLogChannelId) return;
      const e = new EmbedBuilder().setColor(Colors.info).setTitle('✏️ Nachricht bearbeitet')
        .setURL(after.url)
        .addFields(
          { name: 'Vorher', value: clip(before.content || '—', 1024) },
          { name: 'Nachher', value: clip(after.content || '—', 1024) },
          { name: 'Autor', value: `<@${after.author?.id}>`, inline: true }, { name: 'Kanal', value: `<#${after.channelId}>`, inline: true },
        ).setTimestamp();
      await sendToChannel(ctx, cfg.messageLogChannelId, { embeds: [e], allowedMentions: { parse: [] } });
    },
    async guildMemberAdd(ctx, member) {
      const cfg = await ctx.settings.config<ModerationConfig>(member.guild.id, 'moderation');
      const botId = ctx.client.user!.id;
      // Anti-Bot
      if (member.user.bot) {
        if (cfg.antiBot.enabled && !cfg.antiBot.allowedBotIds.includes(member.id) && member.id !== botId) {
          const reason = 'Anti-Bot: nicht freigegebener Bot';
          if (cfg.antiBot.action === 'BAN' && member.bannable) await member.ban({ reason }).catch(() => {});
          else if (member.kickable) await member.kick(reason).catch(() => {});
          await createCase(ctx, { guildId: member.guild.id, type: cfg.antiBot.action, user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason, automod: true, ruleName: 'Anti-Bot' });
        }
        return;
      }
      const ageDays = (Date.now() - member.user.createdTimestamp) / 86400_000;
      if (cfg.antiBot.enabled && cfg.antiBot.minAccountAgeDays > 0 && ageDays < cfg.antiBot.minAccountAgeDays && member.kickable) {
        const reason = `Konto jünger als ${cfg.antiBot.minAccountAgeDays} Tage`;
        await notifyUser(ctx, member.guild, member, 'KICK', reason);
        await member.kick(reason).catch(() => {});
        await createCase(ctx, { guildId: member.guild.id, type: 'KICK', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason, automod: true, ruleName: 'Konto-Alter' });
        return;
      }
      // Raid-Schutz
      if (cfg.raid.enabled) {
        const count = joins.record(member.guild.id, Date.now(), cfg.raid.windowSeconds);
        if (count >= cfg.raid.joinThreshold) await startLockdown(ctx, member, cfg, count);
        if (isRaidActive(member.guild.id)) await raidAction(ctx, member, cfg);
      }
      if (cfg.memberLogChannelId) {
        await sendToChannel(ctx, cfg.memberLogChannelId, { embeds: [new EmbedBuilder().setColor(Colors.success).setTitle('📥 Beitritt')
          .setThumbnail(member.user.displayAvatarURL())
          .setDescription(`<@${member.id}> (${member.user.tag})\nKonto erstellt <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>${ageDays < 7 ? ' ⚠️ **neues Konto**' : ''}`)
          .setFooter({ text: `ID: ${member.id} • Mitglied #${member.guild.memberCount}` }).setTimestamp()], allowedMentions: { parse: [] } });
      }
    },
    async guildMemberRemove(ctx, member) {
      const cfg = await ctx.settings.config<ModerationConfig>(member.guild.id, 'moderation');
      if (!cfg.memberLogChannelId) return;
      await sendToChannel(ctx, cfg.memberLogChannelId, { embeds: [new EmbedBuilder().setColor(Colors.warn).setTitle('📤 Verlassen')
        .setDescription(`<@${member.id}> (${member.user?.tag ?? 'unbekannt'})${member.joinedTimestamp ? `\nBeigetreten <t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : ''}`)
        .setFooter({ text: `ID: ${member.id}` }).setTimestamp()], allowedMentions: { parse: [] } });
    },
  },
  tasks: [
    { name: 'expirations', intervalMs: 30_000, run: processExpirations },
    {
      name: 'raid-end',
      intervalMs: 15_000,
      async run(ctx) {
        tracker.sweep();
        for (const [guildId, l] of lockdowns) {
          if (l.until > Date.now()) continue;
          lockdowns.delete(guildId);
          const guild = ctx.client.guilds.cache.get(guildId);
          if (guild && l.previousLevel !== null) await guild.setVerificationLevel(l.previousLevel, 'Raid-Modus beendet').catch(() => {});
          const cfg = await ctx.settings.config<ModerationConfig>(guildId, 'moderation');
          await sendToChannel(ctx, cfg.raid.alertChannelId ?? cfg.modLogChannelId, { embeds: [successEmbed('Raid-Modus beendet.')] });
          ctx.bus.publish(guildId, 'moderation:raid', { active: false });
        }
      },
    },
  ],
};
