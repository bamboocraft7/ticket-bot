import {
  ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
} from 'discord.js';
import { z } from 'zod';
import type { BotModule, SlashCommand } from '../../core/types.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { Colors, errorEmbed, successEmbed } from '../../lib/embeds.js';
import { canManageRole, requirePerms } from '../../lib/permissions.js';
import { emojiKey } from './logic.js';
import {
  applyMenuSelection, evaluateConditionalRoles, getMenu, handleJoinAutoRoles, processConditionalRoles,
  processPendingAutoRoles, publishMenu,
} from './service.js';

export const rolesConfigSchema = z.object({
  /** Reaktions-Rollen: Reaktion des Benutzers nach Verarbeitung entfernen (für "Klick-Buttons" via Reaktion) */
  removeReactionAfterUse: z.boolean().default(false),
  /** Autorollen erst nach Bestehen des Mitglieder-Screenings vergeben */
  waitForScreening: z.boolean().default(true),
});

const menuAutocomplete = async (i: any) => {
  const menus = await prisma.roleMenu.findMany({ where: { guildId: i.guildId!, title: { contains: i.options.getFocused(), mode: 'insensitive' } }, take: 25 });
  await i.respond(menus.map((m) => ({ name: `${m.title} (${m.type})`.slice(0, 100), value: m.id })));
};

const rolemenu: SlashCommand = {
  data: new SlashCommandBuilder().setName('rolemenu').setDescription('Rollenmenüs (Reaktionen, Buttons, Auswahlmenüs)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((s) => s.setName('create').setDescription('Neues Rollenmenü')
      .addStringOption((o) => o.setName('typ').setDescription('Art').setRequired(true).addChoices(
        { name: 'Emoji-Reaktionen', value: 'REACTION' }, { name: 'Buttons', value: 'BUTTON' }, { name: 'Auswahlmenü', value: 'SELECT' }))
      .addStringOption((o) => o.setName('titel').setDescription('Titel').setRequired(true).setMaxLength(200))
      .addChannelOption((o) => o.setName('kanal').setDescription('Kanal').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Text').setMaxLength(2000))
      .addBooleanOption((o) => o.setName('exklusiv').setDescription('Nur eine Rolle gleichzeitig'))
      .addIntegerOption((o) => o.setName('max').setDescription('Max. Auswahl (Select)').setMinValue(1).setMaxValue(25))
      .addRoleOption((o) => o.setName('voraussetzung').setDescription('Nur Mitglieder mit dieser Rolle')))
    .addSubcommand((s) => s.setName('add').setDescription('Rolle zu Menü hinzufügen')
      .addStringOption((o) => o.setName('menu').setDescription('Menü').setRequired(true).setAutocomplete(true))
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true))
      .addStringOption((o) => o.setName('emoji').setDescription('Emoji (Pflicht bei Reaktionen)'))
      .addStringOption((o) => o.setName('label').setDescription('Beschriftung').setMaxLength(80))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Beschreibung').setMaxLength(100))
      .addIntegerOption((o) => o.setName('stil').setDescription('Button-Farbe').addChoices(
        { name: 'Blau', value: 1 }, { name: 'Grau', value: 2 }, { name: 'Grün', value: 3 }, { name: 'Rot', value: 4 })))
    .addSubcommand((s) => s.setName('remove').setDescription('Rolle aus Menü entfernen')
      .addStringOption((o) => o.setName('menu').setDescription('Menü').setRequired(true).setAutocomplete(true))
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('publish').setDescription('Menü posten/aktualisieren')
      .addStringOption((o) => o.setName('menu').setDescription('Menü').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('delete').setDescription('Menü löschen')
      .addStringOption((o) => o.setName('menu').setDescription('Menü').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Alle Menüs'))
    .toJSON(),
  autocomplete: menuAutocomplete,
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageRoles))) return;
    const guildId = i.guildId!;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const menus = await prisma.roleMenu.findMany({ where: { guildId }, include: { _count: { select: { options: true } } } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('🎭 Rollenmenüs')
        .setDescription(menus.map((m) => `**${m.title}** – ${m.type}, ${m._count.options} Rollen, <#${m.channelId}>${m.messageId ? '' : ' *(nicht gepostet)*'}`).join('\n') || 'Keine Menüs.')], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'create') {
      await ensureGuild(guildId);
      const menu = await prisma.roleMenu.create({ data: {
        guildId, type: i.options.getString('typ', true) as any, title: i.options.getString('titel', true),
        channelId: i.options.getChannel('kanal')?.id ?? i.channelId, description: i.options.getString('beschreibung') ?? '',
        exclusive: i.options.getBoolean('exklusiv') ?? false, maxValues: i.options.getInteger('max'),
        requiredRoleId: i.options.getRole('voraussetzung')?.id ?? null,
      } });
      return i.reply({ embeds: [successEmbed(`Menü **${menu.title}** erstellt. Füge Rollen mit \`/rolemenu add\` hinzu und poste es mit \`/rolemenu publish\`.`)], flags: MessageFlags.Ephemeral });
    }
    const menu = await getMenu(guildId, i.options.getString('menu', true));
    if (!menu) return i.reply({ embeds: [errorEmbed('Menü nicht gefunden.')], flags: MessageFlags.Ephemeral });

    if (sub === 'add') {
      const role = i.options.getRole('rolle', true);
      if (!canManageRole(i.guild!.members.me, role.id)) return i.reply({ embeds: [errorEmbed('Diese Rolle kann ich nicht vergeben – sie muss unter meiner höchsten Rolle liegen.')], flags: MessageFlags.Ephemeral });
      const emoji = i.options.getString('emoji')?.trim() ?? null;
      if (menu.type === 'REACTION' && !emoji) return i.reply({ embeds: [errorEmbed('Reaktionsmenüs brauchen ein Emoji.')], flags: MessageFlags.Ephemeral });
      if (menu.options.length >= 25) return i.reply({ embeds: [errorEmbed('Maximal 25 Rollen pro Menü.')], flags: MessageFlags.Ephemeral });
      if (emoji && menu.options.some((o) => emojiKey(o.emoji) === emojiKey(emoji) && o.roleId !== role.id)) return i.reply({ embeds: [errorEmbed('Dieses Emoji wird schon verwendet.')], flags: MessageFlags.Ephemeral });
      await prisma.roleMenuOption.upsert({
        where: { menuId_roleId: { menuId: menu.id, roleId: role.id } },
        create: { menuId: menu.id, roleId: role.id, emoji, label: i.options.getString('label') ?? role.name, description: i.options.getString('beschreibung'), style: i.options.getInteger('stil') ?? 2, position: menu.options.length },
        update: { emoji, label: i.options.getString('label') ?? role.name, description: i.options.getString('beschreibung'), style: i.options.getInteger('stil') ?? 2 },
      });
      if (menu.messageId) await publishMenu(ctx, guildId, menu.id).catch(() => {});
      return i.reply({ embeds: [successEmbed(`${role} wurde zu **${menu.title}** hinzugefügt.`)], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'remove') {
      const role = i.options.getRole('rolle', true);
      await prisma.roleMenuOption.deleteMany({ where: { menuId: menu.id, roleId: role.id } });
      if (menu.messageId) await publishMenu(ctx, guildId, menu.id).catch(() => {});
      return i.reply({ embeds: [successEmbed(`${role} entfernt.`)], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'publish') {
      if (!menu.options.length) return i.reply({ embeds: [errorEmbed('Das Menü hat noch keine Rollen.')], flags: MessageFlags.Ephemeral });
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const msg = await publishMenu(ctx, guildId, menu.id);
      return i.editReply({ embeds: [successEmbed(`Menü veröffentlicht: ${msg.url}`)] });
    }
    if (sub === 'delete') {
      if (menu.messageId) {
        const ch = await ctx.client.channels.fetch(menu.channelId).catch(() => null);
        if (ch && !ch.isDMBased() && ch.isTextBased()) await ch.messages.delete(menu.messageId).catch(() => {});
      }
      await prisma.roleMenu.delete({ where: { id: menu.id } });
      return i.reply({ embeds: [successEmbed('Menü gelöscht.')], flags: MessageFlags.Ephemeral });
    }
  },
};

const autorole: SlashCommand = {
  data: new SlashCommandBuilder().setName('autorole').setDescription('Automatische Rollen bei Serverbeitritt')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((s) => s.setName('add').setDescription('Autorolle hinzufügen')
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true))
      .addStringOption((o) => o.setName('fuer').setDescription('Für wen').addChoices({ name: 'Alle', value: 'ALL' }, { name: 'Nur Menschen', value: 'HUMANS' }, { name: 'Nur Bots', value: 'BOTS' }))
      .addIntegerOption((o) => o.setName('verzoegerung').setDescription('Sekunden Verzögerung').setMinValue(0).setMaxValue(604800)))
    .addSubcommand((s) => s.setName('remove').setDescription('Autorolle entfernen').addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Alle Autorollen'))
    .toJSON(),
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageRoles))) return;
    const guildId = i.guildId!;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = await prisma.autoRole.findMany({ where: { guildId } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('Autorollen').setDescription(list.map((a) => `<@&${a.roleId}> – ${a.target}${a.delaySeconds ? `, nach ${a.delaySeconds}s` : ''}`).join('\n') || 'Keine.')], flags: MessageFlags.Ephemeral });
    }
    const role = i.options.getRole('rolle', true);
    if (sub === 'remove') {
      await prisma.autoRole.deleteMany({ where: { guildId, roleId: role.id } });
      return i.reply({ embeds: [successEmbed('Autorolle entfernt.')], flags: MessageFlags.Ephemeral });
    }
    if (!canManageRole(i.guild!.members.me, role.id)) return i.reply({ embeds: [errorEmbed('Diese Rolle kann ich nicht vergeben.')], flags: MessageFlags.Ephemeral });
    await ensureGuild(guildId);
    const data = { target: i.options.getString('fuer') ?? 'ALL', delaySeconds: i.options.getInteger('verzoegerung') ?? 0 };
    await prisma.autoRole.upsert({ where: { guildId_roleId: { guildId, roleId: role.id } }, create: { guildId, roleId: role.id, ...data }, update: data });
    return i.reply({ embeds: [successEmbed(`${role} wird neuen Mitgliedern automatisch vergeben.`)], flags: MessageFlags.Ephemeral });
  },
};

const CONDITION_LABEL = { MEMBER_DAYS: 'Tage auf dem Server', MESSAGE_COUNT: 'Nachrichten', LEVEL: 'Level', HAS_ROLE: 'Hat Rolle' } as const;

const condrole: SlashCommand = {
  data: new SlashCommandBuilder().setName('condrole').setDescription('Rollen nach Bedingungen vergeben')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((s) => s.setName('add').setDescription('Bedingte Rolle anlegen')
      .addRoleOption((o) => o.setName('rolle').setDescription('Zu vergebende Rolle').setRequired(true))
      .addStringOption((o) => o.setName('bedingung').setDescription('Bedingung').setRequired(true).addChoices(
        ...Object.entries(CONDITION_LABEL).map(([value, name]) => ({ name, value }))))
      .addStringOption((o) => o.setName('wert').setDescription('Zahl oder Rollen-ID').setRequired(true))
      .addBooleanOption((o) => o.setName('entfernen').setDescription('Entfernen, wenn Bedingung nicht mehr erfüllt')))
    .addSubcommand((s) => s.setName('remove').setDescription('Bedingte Rolle löschen').addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Alle bedingten Rollen'))
    .toJSON(),
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageRoles))) return;
    const guildId = i.guildId!;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const list = await prisma.conditionalRole.findMany({ where: { guildId } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('Bedingte Rollen').setDescription(list.map((c) => `<@&${c.roleId}> ← ${CONDITION_LABEL[c.condition]} ${c.condition === 'HAS_ROLE' ? `<@&${c.value}>` : `≥ ${c.value}`}${c.removeIfUnmet ? ' (wird entfernt)' : ''}`).join('\n') || 'Keine.')], flags: MessageFlags.Ephemeral });
    }
    const role = i.options.getRole('rolle', true);
    if (sub === 'remove') {
      await prisma.conditionalRole.deleteMany({ where: { guildId, roleId: role.id } });
      return i.reply({ embeds: [successEmbed('Entfernt.')], flags: MessageFlags.Ephemeral });
    }
    const condition = i.options.getString('bedingung', true) as keyof typeof CONDITION_LABEL;
    const value = i.options.getString('wert', true).replace(/[<@&>]/g, '').trim();
    if (condition === 'HAS_ROLE' ? !/^\d{17,20}$/.test(value) : !/^\d{1,7}$/.test(value)) return i.reply({ embeds: [errorEmbed('Ungültiger Wert.')], flags: MessageFlags.Ephemeral });
    if (!canManageRole(i.guild!.members.me, role.id)) return i.reply({ embeds: [errorEmbed('Diese Rolle kann ich nicht vergeben.')], flags: MessageFlags.Ephemeral });
    await ensureGuild(guildId);
    await prisma.conditionalRole.create({ data: { guildId, roleId: role.id, condition, value, removeIfUnmet: i.options.getBoolean('entfernen') ?? false } });
    return i.reply({ embeds: [successEmbed(`${role} wird automatisch vergeben: ${CONDITION_LABEL[condition]} ${condition === 'HAS_ROLE' ? `<@&${value}>` : `≥ ${value}`}. Prüfung alle 10 Minuten.`)], flags: MessageFlags.Ephemeral });
  },
};

async function findReactionMenu(messageId: string) {
  return prisma.roleMenu.findFirst({ where: { messageId, type: 'REACTION' }, include: { options: true } });
}

export const rolesModule: BotModule<z.infer<typeof rolesConfigSchema>> = {
  name: 'roles',
  displayName: 'Reaction Roles',
  description: 'Rollen per Reaktion, Button oder Auswahlmenü, exklusive Gruppen, Autorollen und bedingte Rollen.',
  toggleable: true,
  defaultEnabled: true,
  configSchema: rolesConfigSchema,
  commands: [rolemenu, autorole, condrole],
  events: {
    async messageReactionAdd(ctx, reaction, user) {
      if (user.bot) return;
      if (reaction.partial) await reaction.fetch().catch(() => null);
      const menu = await findReactionMenu(reaction.message.id);
      if (!menu || !reaction.message.guild) return;
      const key = reaction.emoji.id ?? reaction.emoji.name;
      const opt = menu.options.find((o) => emojiKey(o.emoji) === key);
      if (!opt) return;
      const member = await reaction.message.guild.members.fetch(user.id).catch(() => null);
      if (!member) return;
      const res = await applyMenuSelection(member, menu, [opt.roleId], 'add');
      const cfg = await ctx.settings.config<z.infer<typeof rolesConfigSchema>>(menu.guildId, 'roles');
      if (!res.ok) { await reaction.users.remove(user.id).catch(() => {}); return; }
      if (menu.exclusive) {
        // andere Reaktionen dieses Benutzers entfernen
        for (const r of reaction.message.reactions.cache.values()) {
          if ((r.emoji.id ?? r.emoji.name) !== key && r.users.cache.has(user.id)) await r.users.remove(user.id).catch(() => {});
        }
      }
      if (cfg.removeReactionAfterUse) await reaction.users.remove(user.id).catch(() => {});
    },
    async messageReactionRemove(ctx, reaction, user) {
      if (user.bot) return;
      const cfg = await ctx.settings.config<z.infer<typeof rolesConfigSchema>>(reaction.message.guildId!, 'roles');
      if (cfg.removeReactionAfterUse) return; // dort ist Entfernen der Reaktion kein Abwählen
      const menu = await findReactionMenu(reaction.message.id);
      if (!menu || !reaction.message.guild) return;
      const key = reaction.emoji.id ?? reaction.emoji.name;
      const opt = menu.options.find((o) => emojiKey(o.emoji) === key);
      if (!opt) return;
      const member = await reaction.message.guild.members.fetch(user.id).catch(() => null);
      if (member) await applyMenuSelection(member, menu, [opt.roleId], 'remove');
    },
    async guildMemberAdd(ctx, member) {
      const cfg = await ctx.settings.config<z.infer<typeof rolesConfigSchema>>(member.guild.id, 'roles');
      if (cfg.waitForScreening && member.pending) return; // wird in guildMemberUpdate nachgeholt
      await handleJoinAutoRoles(ctx, member);
    },
    async guildMemberUpdate(ctx, before, after) {
      if (before.pending && !after.pending) await handleJoinAutoRoles(ctx, after);
    },
    async messageDelete(_ctx, msg) {
      // gelöschte Menü-Nachricht → Verknüpfung lösen, Menü bleibt zum erneuten Posten
      if (msg.guildId) await prisma.roleMenu.updateMany({ where: { guildId: msg.guildId, messageId: msg.id }, data: { messageId: null } });
    },
  },
  async handleComponent(i) {
    if (!i.inCachedGuild()) return;
    const [, action, menuId, roleId] = i.customId.split(':');
    const menu = await getMenu(i.guildId, menuId!);
    if (!menu) return i.reply({ embeds: [errorEmbed('Dieses Menü existiert nicht mehr.')], flags: MessageFlags.Ephemeral });
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    let res;
    if (action === 'btn' && i.isButton()) res = await applyMenuSelection(i.member, menu, [roleId!], 'toggle');
    else if (action === 'sel' && i.isStringSelectMenu()) res = await applyMenuSelection(i.member, menu, i.values, 'set');
    else if (action === 'clear' && i.isButton()) res = await applyMenuSelection(i.member, menu, [], 'set');
    else return i.editReply({ content: 'Unbekannte Aktion.' });
    await i.editReply({ embeds: [res.ok ? successEmbed(res.message) : errorEmbed(res.message)] });
  },
  tasks: [
    { name: 'pending-autoroles', intervalMs: 15_000, run: processPendingAutoRoles },
    { name: 'conditional-roles', intervalMs: 10 * 60_000, run: processConditionalRoles },
  ],
};

export { evaluateConditionalRoles };
