import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  PermissionFlagsBits, SlashCommandBuilder,
} from 'discord.js';
import { z } from 'zod';
import type { BotModule, SlashCommand } from '../../core/types.js';
import { prisma } from '../../lib/prisma.js';
import { Colors, errorEmbed, successEmbed } from '../../lib/embeds.js';
import { requirePerms, canManageRole } from '../../lib/permissions.js';
import { effectiveMultiplier, rollXp } from './xp.js';
import {
  adjustXp, getRank, grantMessageXp, handleLevelChange, leaderboard, progress, syncLevel, type LevelingConfig,
} from './service.js';
import { renderRankCard } from './card.js';

const snowflake = z.string().regex(/^\d{17,20}$/);

export const levelingConfigSchema = z.object({
  xpMin: z.number().int().min(0).max(1000).default(15),
  xpMax: z.number().int().min(0).max(1000).default(25),
  cooldownSeconds: z.number().int().min(0).max(3600).default(60),
  voiceXpPerMinute: z.number().int().min(0).max(100).default(0),
  levelUpMessage: z.string().min(1).max(1500).default('🎉 {user} hat **Level {level}** erreicht!'),
  levelUpTarget: z.enum(['current', 'dm', 'none', 'channel']).default('current'),
  levelUpChannelId: snowflake.nullable().default(null),
  ignoredChannels: z.array(snowflake).max(100).default([]),
  ignoredRoles: z.array(snowflake).max(100).default([]),
  roleBoosts: z.array(z.object({ roleId: snowflake, multiplier: z.number().min(0).max(10) })).max(25).default([]),
  channelBoosts: z.array(z.object({ channelId: snowflake, multiplier: z.number().min(0).max(10) })).max(25).default([]),
  stackRewards: z.boolean().default(true),
  cardAccent: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#7c5cff'),
});

const rank: SlashCommand = {
  data: new SlashCommandBuilder().setName('rank').setDescription('Zeigt deine Levelkarte')
    .addUserOption((o) => o.setName('user').setDescription('Anderer Benutzer')).toJSON(),
  async execute(i, ctx) {
    const user = i.options.getUser('user') ?? i.user;
    if (user.bot) return i.reply({ embeds: [errorEmbed('Bots sammeln keine XP.')], flags: MessageFlags.Ephemeral });
    await i.deferReply();
    const row = await prisma.memberLevel.findUnique({ where: { guildId_userId: { guildId: i.guildId!, userId: user.id } } });
    const xp = row?.xp ?? 0;
    const p = progress(xp);
    const cfg = await ctx.settings.config<LevelingConfig>(i.guildId!, 'leveling');
    const png = await renderRankCard({
      username: user.globalName ?? user.username,
      avatarUrl: user.displayAvatarURL({ extension: 'png', size: 256 }),
      level: p.level, rank: row ? await getRank(i.guildId!, user.id) : 0,
      current: p.current, needed: p.needed, totalXp: xp, accent: cfg.cardAccent,
    });
    await i.editReply({ files: [new AttachmentBuilder(png, { name: 'rank.png' })] });
  },
};

async function leaderboardPage(guildId: string, page: number) {
  const per = 10;
  const { rows, total } = await leaderboard(guildId, per, page * per);
  const pages = Math.max(1, Math.ceil(total / per));
  const medal = (n: number) => (n === 1 ? '🥇' : n === 2 ? '🥈' : n === 3 ? '🥉' : `\`#${n}\``);
  const embed = new EmbedBuilder().setColor(Colors.brand).setTitle('🏆 Level-Rangliste')
    .setDescription(rows.length ? rows.map((r, idx) => `${medal(page * per + idx + 1)} <@${r.userId}> – Level **${r.level}** • ${r.xp.toLocaleString('de-DE')} XP`).join('\n') : 'Noch keine Einträge.')
    .setFooter({ text: `Seite ${page + 1}/${pages} • ${total} Mitglieder` });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`leveling:lb:${page - 1}`).setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`leveling:lb:${page + 1}`).setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(page + 1 >= pages),
  );
  return { embeds: [embed], components: [row] };
}

const lb: SlashCommand = {
  data: new SlashCommandBuilder().setName('leaderboard').setDescription('Level-Rangliste des Servers')
    .addIntegerOption((o) => o.setName('seite').setDescription('Seite').setMinValue(1)).toJSON(),
  async execute(i) {
    const page = (i.options.getInteger('seite') ?? 1) - 1;
    await i.reply(await leaderboardPage(i.guildId!, page));
  },
};

const xpCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('xp').setDescription('XP von Mitgliedern verwalten')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('add').setDescription('XP hinzufügen')
      .addUserOption((o) => o.setName('user').setDescription('Mitglied').setRequired(true))
      .addIntegerOption((o) => o.setName('menge').setDescription('XP').setRequired(true).setMinValue(1).setMaxValue(10_000_000)))
    .addSubcommand((s) => s.setName('remove').setDescription('XP abziehen')
      .addUserOption((o) => o.setName('user').setDescription('Mitglied').setRequired(true))
      .addIntegerOption((o) => o.setName('menge').setDescription('XP').setRequired(true).setMinValue(1).setMaxValue(10_000_000)))
    .addSubcommand((s) => s.setName('set').setDescription('XP setzen')
      .addUserOption((o) => o.setName('user').setDescription('Mitglied').setRequired(true))
      .addIntegerOption((o) => o.setName('menge').setDescription('XP').setRequired(true).setMinValue(0).setMaxValue(10_000_000)))
    .addSubcommand((s) => s.setName('reset').setDescription('XP eines Mitglieds zurücksetzen')
      .addUserOption((o) => o.setName('user').setDescription('Mitglied').setRequired(true)))
    .addSubcommand((s) => s.setName('reset-all').setDescription('ALLE XP des Servers zurücksetzen'))
    .toJSON(),
  async execute(i, ctx) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageGuild))) return;
    const sub = i.options.getSubcommand();
    if (sub === 'reset-all') {
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`leveling:resetall:${i.user.id}`).setLabel('Ja, alles zurücksetzen').setStyle(ButtonStyle.Danger),
      );
      return i.reply({ embeds: [errorEmbed('Wirklich **alle** XP und Level dieses Servers löschen? Das kann nicht rückgängig gemacht werden.')], components: [row], flags: MessageFlags.Ephemeral });
    }
    const user = i.options.getUser('user', true);
    if (user.bot) return i.reply({ embeds: [errorEmbed('Bots sammeln keine XP.')], flags: MessageFlags.Ephemeral });
    const mode = sub === 'reset' ? 'set' : (sub as 'add' | 'remove' | 'set');
    const amount = sub === 'reset' ? 0 : i.options.getInteger('menge', true);
    const res = await adjustXp(i.guildId!, user.id, mode, amount);
    const member = await i.guild!.members.fetch(user.id).catch(() => null);
    const cfg = await ctx.settings.config<LevelingConfig>(i.guildId!, 'leveling');
    if (member && res.change) await handleLevelChange(ctx, member, res.change, { ...cfg, levelUpTarget: 'none' }, null);
    ctx.bus.publish(i.guildId!, 'leveling:updated', { userId: user.id });
    return i.reply({ embeds: [successEmbed(`${user} hat jetzt **${res.xp.toLocaleString('de-DE')} XP** (Level ${res.level}).`)], flags: MessageFlags.Ephemeral });
  },
};

const rewardsCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('levelrewards').setDescription('Rollen-Belohnungen für Level')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((s) => s.setName('add').setDescription('Belohnung hinzufügen')
      .addIntegerOption((o) => o.setName('level').setDescription('Level').setRequired(true).setMinValue(1).setMaxValue(1000))
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true))
      .addBooleanOption((o) => o.setName('ersetzen').setDescription('Bei höherer Belohnung entfernen?')))
    .addSubcommand((s) => s.setName('remove').setDescription('Belohnung entfernen')
      .addIntegerOption((o) => o.setName('level').setDescription('Level').setRequired(true))
      .addRoleOption((o) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('Alle Belohnungen'))
    .toJSON(),
  async execute(i) {
    if (!(await requirePerms(i, PermissionFlagsBits.ManageRoles))) return;
    const sub = i.options.getSubcommand();
    const guildId = i.guildId!;
    if (sub === 'list') {
      const rewards = await prisma.levelReward.findMany({ where: { guildId }, orderBy: { level: 'asc' } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('🎁 Level-Belohnungen')
        .setDescription(rewards.map((r) => `Level **${r.level}** → <@&${r.roleId}>${r.removeOnHigher ? ' (wird ersetzt)' : ''}`).join('\n') || 'Keine Belohnungen.')], flags: MessageFlags.Ephemeral });
    }
    const level = i.options.getInteger('level', true);
    const role = i.options.getRole('rolle', true);
    if (sub === 'add') {
      if (!canManageRole(i.guild!.members.me, role.id)) return i.reply({ embeds: [errorEmbed('Diese Rolle kann ich nicht vergeben (Rollen-Hierarchie/verwaltete Rolle).')], flags: MessageFlags.Ephemeral });
      await prisma.levelReward.upsert({
        where: { guildId_level_roleId: { guildId, level, roleId: role.id } },
        create: { guildId, level, roleId: role.id, removeOnHigher: i.options.getBoolean('ersetzen') ?? false },
        update: { removeOnHigher: i.options.getBoolean('ersetzen') ?? false },
      });
      return i.reply({ embeds: [successEmbed(`Ab Level **${level}** gibt es ${role}.`)], flags: MessageFlags.Ephemeral });
    }
    const del = await prisma.levelReward.deleteMany({ where: { guildId, level, roleId: role.id } });
    return i.reply({ embeds: [del.count ? successEmbed('Belohnung entfernt.') : errorEmbed('Keine solche Belohnung.')], flags: MessageFlags.Ephemeral });
  },
};

export const levelingModule: BotModule<z.infer<typeof levelingConfigSchema>> = {
  name: 'leveling',
  displayName: 'Level & XP',
  description: 'XP für Aktivität, Ranglisten, Levelkarten und automatische Rollenbelohnungen.',
  toggleable: true,
  defaultEnabled: true,
  configSchema: levelingConfigSchema,
  commands: [rank, lb, xpCmd, rewardsCmd],
  events: {
    async messageCreate(ctx, msg) {
      if (!msg.inGuild() || msg.author.bot || msg.webhookId || msg.system) return;
      const cfg = await ctx.settings.config<LevelingConfig>(msg.guildId, 'leveling');
      const parentId = msg.channel.isThread() ? msg.channel.parentId : null;
      if (cfg.ignoredChannels.includes(msg.channelId) || (parentId && cfg.ignoredChannels.includes(parentId))) return;
      const member = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null));
      if (!member) return;
      const roleIds = [...member.roles.cache.keys()];
      if (cfg.ignoredRoles.some((r) => roleIds.includes(r))) return;
      const roleMult = effectiveMultiplier(roleIds, cfg.roleBoosts);
      const chanMult = cfg.channelBoosts.find((b) => b.channelId === msg.channelId || b.channelId === parentId)?.multiplier ?? 1;
      const amount = rollXp(cfg.xpMin, cfg.xpMax, roleMult * chanMult);
      const change = await grantMessageXp(msg.guildId, msg.author.id, amount, cfg.cooldownSeconds);
      if (change) await handleLevelChange(ctx, member, change, cfg, msg.channelId);
    },
  },
  async handleComponent(i, ctx) {
    if (!i.isButton()) return;
    const [, action, arg] = i.customId.split(':');
    if (action === 'lb') {
      return i.update(await leaderboardPage(i.guildId!, Math.max(0, Number(arg) || 0)));
    }
    if (action === 'resetall') {
      if (i.user.id !== arg || !i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        return i.reply({ embeds: [errorEmbed('Nicht erlaubt.')], flags: MessageFlags.Ephemeral });
      }
      const res = await prisma.memberLevel.deleteMany({ where: { guildId: i.guildId! } });
      ctx.bus.publish(i.guildId!, 'leveling:reset', {});
      return i.update({ embeds: [successEmbed(`${res.count} Einträge zurückgesetzt.`)], components: [] });
    }
  },
  tasks: [{
    name: 'voice-xp',
    intervalMs: 60_000,
    async run(ctx) {
      for (const guild of ctx.client.guilds.cache.values()) {
        const { enabled, config: cfg } = await ctx.settings.get<LevelingConfig>(guild.id, 'leveling');
        if (!enabled || cfg.voiceXpPerMinute <= 0) continue;
        for (const vs of guild.voiceStates.cache.values()) {
          const ch = vs.channel;
          if (!ch) continue;
          if (!vs.member || vs.member.user.bot || vs.selfMute || vs.selfDeaf || vs.serverMute || vs.serverDeaf) continue;
          if (ch.id === guild.afkChannelId || cfg.ignoredChannels.includes(ch.id)) continue;
          const humans = ch.members.filter((m) => !m.user.bot).size;
          if (humans < 2) continue; // kein Farming allein im Channel
          await prisma.memberLevel.upsert({
            where: { guildId_userId: { guildId: guild.id, userId: vs.id } },
            create: { guildId: guild.id, userId: vs.id, xp: cfg.voiceXpPerMinute, voiceMinutes: 1 },
            update: { xp: { increment: cfg.voiceXpPerMinute }, voiceMinutes: { increment: 1 } },
          });
          const change = await syncLevel(guild.id, vs.id);
          if (change) await handleLevelChange(ctx, vs.member, change, cfg, null);
        }
      }
    },
  }],
};
