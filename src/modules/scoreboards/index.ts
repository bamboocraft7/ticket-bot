import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, type ChatInputCommandInteraction,
  EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
} from 'discord.js';
import type { Scoreboard } from '@prisma/client';
import { z } from 'zod';
import type { BotContext, BotModule, ComponentInteraction, SlashCommand } from '../../core/types.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { Colors, clip, errorEmbed, successEmbed } from '../../lib/embeds.js';
import { canManageRole, memberHasRole } from '../../lib/permissions.js';
import {
  TYPE_LABEL, activeSeason, adjustPoints, applyHighscore, confirmMatch, createBoard, endSeason, findBoard,
  leaderboardEmbed, matchEmbed, playerProfile, rejectMatch, reportMatch, standings, syncPlacementRewards, touchBoard,
  updatePublicBoard, valueOf,
} from './service.js';
import { getTournament, refreshTournamentMessage, reportTournamentWinner, startTournament, tournamentEmbed } from './tournament.js';

export const scoreboardsConfigSchema = z.object({
  /** Kanal, in dem Ergebnis-Meldungen zur Bestätigung gepostet werden (sonst aktueller Kanal) */
  reviewChannelId: z.string().regex(/^\d{17,20}$/).nullable().default(null),
});

function isBoardModerator(member: unknown, perms: Readonly<{ has(p: bigint): boolean }> | null, board: Scoreboard | null) {
  if (perms?.has(PermissionFlagsBits.ManageGuild)) return true;
  return !!board?.moderatorRoleId && memberHasRole(member, board.moderatorRoleId);
}

async function requireBoard(i: ChatInputCommandInteraction, opt = 'board') {
  const b = await findBoard(i.guildId!, i.options.getString(opt, true));
  if (!b) await i.reply({ embeds: [errorEmbed('Scoreboard nicht gefunden.')], flags: MessageFlags.Ephemeral });
  return b;
}

async function requireModerator(i: ChatInputCommandInteraction, board: Scoreboard | null) {
  if (isBoardModerator(i.member, i.memberPermissions, board)) return true;
  await i.reply({ embeds: [errorEmbed('Nur Moderatoren dieses Scoreboards dürfen das.')], flags: MessageFlags.Ephemeral });
  return false;
}

const boardAutocomplete = async (i: any) => {
  const focused = i.options.getFocused(true);
  if (focused.name === 'turnier') {
    const ts = await prisma.tournament.findMany({ where: { guildId: i.guildId!, name: { contains: focused.value, mode: 'insensitive' }, status: { in: ['REGISTRATION', 'RUNNING'] } }, take: 25 });
    return i.respond(ts.map((t) => ({ name: `${t.name} (${t.status})`.slice(0, 100), value: t.id })));
  }
  const boards = await prisma.scoreboard.findMany({ where: { guildId: i.guildId!, name: { contains: focused.value, mode: 'insensitive' } }, take: 25 });
  await i.respond(boards.map((b) => ({ name: `${b.name}${b.game ? ` (${b.game})` : ''} – ${TYPE_LABEL[b.type]}`.slice(0, 100), value: b.id })));
};

const boardOpt = (s: any) => s.addStringOption((o: any) => o.setName('board').setDescription('Scoreboard').setRequired(true).setAutocomplete(true));

function lbComponents(boardId: string, page: number, pages: number, seasonId?: string) {
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`scoreboards:lb:${boardId}:${page - 1}:${seasonId ?? ''}`).setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`scoreboards:lb:${boardId}:${page + 1}:${seasonId ?? ''}`).setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(page + 1 >= pages),
  )];
}

const scoreboard: SlashCommand = {
  data: new SlashCommandBuilder().setName('scoreboard').setDescription('Ranglisten verwalten')
    .addSubcommand((s) => s.setName('create').setDescription('Neues Scoreboard (Admin)')
      .addStringOption((o) => o.setName('name').setDescription('Name').setRequired(true).setMaxLength(60))
      .addStringOption((o) => o.setName('typ').setDescription('Art').setRequired(true).addChoices(
        { name: 'Punkte', value: 'POINTS' }, { name: 'ELO-Ranking', value: 'ELO' }, { name: 'Highscore', value: 'HIGHSCORE' }))
      .addStringOption((o) => o.setName('spiel').setDescription('Spiel, z. B. Minecraft PvP').setMaxLength(60))
      .addStringOption((o) => o.setName('beschreibung').setDescription('Beschreibung').setMaxLength(500))
      .addBooleanOption((o) => o.setName('bestaetigung').setDescription('Ergebnisse müssen bestätigt werden (Standard: ja)'))
      .addBooleanOption((o) => o.setName('niedriger_besser').setDescription('Highscore: niedriger ist besser (z. B. Zeiten)'))
      .addIntegerOption((o) => o.setName('start_elo').setDescription('Start-Rating').setMinValue(0).setMaxValue(5000))
      .addIntegerOption((o) => o.setName('k_faktor').setDescription('ELO-K-Faktor').setMinValue(1).setMaxValue(200))
      .addRoleOption((o) => o.setName('moderator_rolle').setDescription('Diese Rolle darf Ergebnisse bestätigen')))
    .addSubcommand((s) => boardOpt(s.setName('delete').setDescription('Scoreboard löschen (Admin)')))
    .addSubcommand((s) => s.setName('list').setDescription('Alle Scoreboards'))
    .addSubcommand((s) => boardOpt(s.setName('show').setDescription('Rangliste anzeigen'))
      .addIntegerOption((o: any) => o.setName('top').setDescription('Top 10 oder Top 100').addChoices({ name: 'Top 10', value: 10 }, { name: 'Top 100 (Datei)', value: 100 }))
      .addIntegerOption((o: any) => o.setName('saison').setDescription('Saison-Nummer (historisch)').setMinValue(1)))
    .addSubcommand((s) => boardOpt(s.setName('public').setDescription('Öffentliches, automatisch aktualisiertes Leaderboard'))
      .addChannelOption((o: any) => o.setName('kanal').setDescription('Kanal').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addIntegerOption((o: any) => o.setName('groesse').setDescription('Anzahl Plätze').setMinValue(3).setMaxValue(25)))
    .addSubcommand((s) => boardOpt(s.setName('reward').setDescription('Rolle für Platzierungen'))
      .addIntegerOption((o: any) => o.setName('von').setDescription('Ab Platz').setRequired(true).setMinValue(1).setMaxValue(100))
      .addIntegerOption((o: any) => o.setName('bis').setDescription('Bis Platz').setRequired(true).setMinValue(1).setMaxValue(100))
      .addRoleOption((o: any) => o.setName('rolle').setDescription('Rolle').setRequired(true)))
    .toJSON(),
  autocomplete: boardAutocomplete,
  async execute(i, ctx) {
    const sub = i.options.getSubcommand();
    const guildId = i.guildId!;
    if (sub === 'list') {
      const boards = await prisma.scoreboard.findMany({ where: { guildId }, include: { _count: { select: { matches: true } } } });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle('🏆 Scoreboards')
        .setDescription(boards.map((b) => `**${b.name}**${b.game ? ` (${b.game})` : ''} – ${TYPE_LABEL[b.type]} • ${b._count.matches} Matches${b.publicChannelId ? ` • 📌 <#${b.publicChannelId}>` : ''}`).join('\n') || 'Noch keine Scoreboards.')], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'create') {
      if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply({ embeds: [errorEmbed('Nur Admins (Server verwalten).')], flags: MessageFlags.Ephemeral });
      const name = i.options.getString('name', true);
      if (await findBoard(guildId, name)) return i.reply({ embeds: [errorEmbed('Ein Scoreboard mit diesem Namen existiert bereits.')], flags: MessageFlags.Ephemeral });
      const b = await createBoard(guildId, {
        name, type: i.options.getString('typ', true) as Scoreboard['type'], game: i.options.getString('spiel') ?? '',
        description: i.options.getString('beschreibung') ?? '', requireConfirmation: i.options.getBoolean('bestaetigung') ?? true,
        lowerIsBetter: i.options.getBoolean('niedriger_besser') ?? false,
        startingRating: i.options.getInteger('start_elo') ?? 1000, kFactor: i.options.getInteger('k_faktor') ?? 32,
      });
      const modRole = i.options.getRole('moderator_rolle');
      if (modRole) await prisma.scoreboard.update({ where: { id: b.id }, data: { moderatorRoleId: modRole.id } });
      ctx.bus.publish(guildId, 'scoreboards:updated', { boardId: b.id });
      return i.reply({ embeds: [successEmbed(`Scoreboard **${b.name}** (${TYPE_LABEL[b.type]}) erstellt. Saison 1 läuft.`)], flags: MessageFlags.Ephemeral });
    }
    const board = await requireBoard(i);
    if (!board) return;
    if (sub === 'show') {
      const top = i.options.getInteger('top') ?? 10;
      const seasonNo = i.options.getInteger('saison');
      const season = seasonNo ? await prisma.season.findUnique({ where: { boardId_number: { boardId: board.id, number: seasonNo } } }) : await activeSeason(board.id);
      if (!season) return i.reply({ embeds: [errorEmbed('Saison nicht gefunden.')], flags: MessageFlags.Ephemeral });
      if (top === 100) {
        const rows = await standings(board, season.id, 100);
        const text = rows.map((e, idx) => `${String(idx + 1).padStart(3)}. ${e.userId}  ${valueOf(board, e).replace(/\*/g, '')}`).join('\n');
        const names = await Promise.all(rows.map((r) => ctx.client.users.fetch(r.userId).then((u) => u.username).catch(() => r.userId)));
        const pretty = rows.map((e, idx) => `${String(idx + 1).padStart(3)}. ${names[idx]!.padEnd(24)} ${valueOf(board, e).replace(/\*/g, '')}`).join('\n');
        return i.reply({ content: `**${board.name}** – Top 100 (${season.name})`, files: [new AttachmentBuilder(Buffer.from(pretty || text || 'Keine Einträge', 'utf8'), { name: 'top100.txt' })] });
      }
      const { embed, page, pages } = await leaderboardEmbed(board, { seasonId: season.id });
      return i.reply({ embeds: [embed], components: lbComponents(board.id, page, pages, season.id) });
    }
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply({ embeds: [errorEmbed('Nur Admins (Server verwalten).')], flags: MessageFlags.Ephemeral });
    if (sub === 'delete') {
      await prisma.scoreboard.delete({ where: { id: board.id } });
      ctx.bus.publish(guildId, 'scoreboards:updated', { boardId: board.id });
      return i.reply({ embeds: [successEmbed(`Scoreboard **${board.name}** gelöscht.`)], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'public') {
      const ch = i.options.getChannel('kanal', true);
      await prisma.scoreboard.update({ where: { id: board.id }, data: { publicChannelId: ch.id, publicMessageId: null, publicSize: i.options.getInteger('groesse') ?? 10 } });
      await updatePublicBoard(ctx, board.id);
      return i.reply({ embeds: [successEmbed(`Öffentliches Leaderboard in <#${ch.id}> – wird automatisch aktualisiert.`)], flags: MessageFlags.Ephemeral });
    }
    if (sub === 'reward') {
      const from = i.options.getInteger('von', true), to = i.options.getInteger('bis', true);
      const role = i.options.getRole('rolle', true);
      if (to < from) return i.reply({ embeds: [errorEmbed('„bis“ muss ≥ „von“ sein.')], flags: MessageFlags.Ephemeral });
      if (!canManageRole(i.guild!.members.me, role.id)) return i.reply({ embeds: [errorEmbed('Diese Rolle kann ich nicht vergeben.')], flags: MessageFlags.Ephemeral });
      await prisma.placementReward.create({ data: { boardId: board.id, fromPlace: from, toPlace: to, roleId: role.id } });
      await syncPlacementRewards(ctx, board);
      return i.reply({ embeds: [successEmbed(`Platz ${from}–${to} erhält ${role}.`)], flags: MessageFlags.Ephemeral });
    }
  },
};

const points: SlashCommand = {
  data: new SlashCommandBuilder().setName('points').setDescription('Punkte manuell vergeben')
    .addSubcommand((s) => boardOpt(s.setName('add').setDescription('Punkte hinzufügen'))
      .addUserOption((o: any) => o.setName('user').setDescription('Spieler').setRequired(true))
      .addIntegerOption((o: any) => o.setName('menge').setDescription('Punkte').setRequired(true).setMinValue(1).setMaxValue(1_000_000))
      .addStringOption((o: any) => o.setName('grund').setDescription('Grund').setMaxLength(200)))
    .addSubcommand((s) => boardOpt(s.setName('remove').setDescription('Punkte abziehen'))
      .addUserOption((o: any) => o.setName('user').setDescription('Spieler').setRequired(true))
      .addIntegerOption((o: any) => o.setName('menge').setDescription('Punkte').setRequired(true).setMinValue(1).setMaxValue(1_000_000))
      .addStringOption((o: any) => o.setName('grund').setDescription('Grund').setMaxLength(200)))
    .addSubcommand((s) => boardOpt(s.setName('set').setDescription('Punkte setzen'))
      .addUserOption((o: any) => o.setName('user').setDescription('Spieler').setRequired(true))
      .addIntegerOption((o: any) => o.setName('menge').setDescription('Punkte').setRequired(true).setMinValue(-1_000_000).setMaxValue(1_000_000))
      .addStringOption((o: any) => o.setName('grund').setDescription('Grund').setMaxLength(200)))
    .toJSON(),
  autocomplete: boardAutocomplete,
  async execute(i, ctx) {
    const board = await requireBoard(i);
    if (!board || !(await requireModerator(i, board))) return;
    const user = i.options.getUser('user', true);
    const total = await adjustPoints(ctx, board, user.id, i.user.id, i.options.getSubcommand() as 'add' | 'remove' | 'set', i.options.getInteger('menge', true), i.options.getString('grund') ?? '');
    return i.reply({ embeds: [successEmbed(`${user} hat jetzt **${total}** Punkte in **${board.name}**.`)], allowedMentions: { parse: [] } });
  },
};

const highscore: SlashCommand = {
  data: boardOpt(new SlashCommandBuilder().setName('highscore').setDescription('Highscore einreichen'))
    .addNumberOption((o: any) => o.setName('wert').setDescription('Dein Ergebnis').setRequired(true))
    .addAttachmentOption((o: any) => o.setName('beweis').setDescription('Screenshot als Beweis'))
    .addUserOption((o: any) => o.setName('fuer').setDescription('(Moderatoren) für anderen Spieler eintragen'))
    .toJSON(),
  autocomplete: boardAutocomplete,
  async execute(i, ctx) {
    const board = await requireBoard(i);
    if (!board) return;
    if (board.type !== 'HIGHSCORE') return i.reply({ embeds: [errorEmbed('Dieses Board ist kein Highscore-Board.')], flags: MessageFlags.Ephemeral });
    const value = i.options.getNumber('wert', true);
    const forUser = i.options.getUser('fuer');
    const isMod = isBoardModerator(i.member, i.memberPermissions, board);
    if (forUser && !isMod) return i.reply({ embeds: [errorEmbed('Nur Moderatoren können für andere eintragen.')], flags: MessageFlags.Ephemeral });
    const userId = forUser?.id ?? i.user.id;
    if (!board.requireConfirmation || isMod) {
      const res = await applyHighscore(ctx, board, userId, value, i.user.id);
      return i.reply({ embeds: [res.better ? successEmbed(`🎯 Neuer Highscore für <@${userId}>: **${value}**${res.previous !== null ? ` (vorher ${res.previous})` : ''}`) : errorEmbed(`Kein neuer Bestwert (aktuell ${res.previous}).`)], allowedMentions: { parse: [] } });
    }
    const proof = i.options.getAttachment('beweis');
    const sub = await prisma.scoreSubmission.create({ data: { boardId: board.id, userId, value, proofUrl: proof?.url ?? null } });
    const cfg = await ctx.settings.config<z.infer<typeof scoreboardsConfigSchema>>(i.guildId!, 'scoreboards');
    const e = new EmbedBuilder().setColor(Colors.warn).setTitle(`🎯 Highscore-Einreichung – ${board.name}`)
      .setDescription(`<@${userId}> meldet **${value}**\n⏳ Wartet auf Bestätigung durch einen Moderator.`).setFooter({ text: `ID: ${sub.id}` });
    if (proof?.contentType?.startsWith('image/')) e.setImage(proof.url);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`scoreboards:hok:${sub.id}`).setLabel('Bestätigen').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`scoreboards:hno:${sub.id}`).setLabel('Ablehnen').setStyle(ButtonStyle.Danger),
    );
    const target = cfg.reviewChannelId ? await ctx.client.channels.fetch(cfg.reviewChannelId).catch(() => null) : null;
    if (target && !target.isDMBased() && target.isTextBased()) {
      const m = await target.send({ embeds: [e], components: [row], allowedMentions: { parse: [] } });
      await prisma.scoreSubmission.update({ where: { id: sub.id }, data: { channelId: target.id, messageId: m.id } });
      return i.reply({ embeds: [successEmbed('Eingereicht! Ein Moderator prüft dein Ergebnis.')], flags: MessageFlags.Ephemeral });
    }
    return i.reply({ embeds: [e], components: [row], allowedMentions: { parse: [] } });
  },
};

function parseMentions(raw: string | null): string[] {
  if (!raw) return [];
  return [...raw.matchAll(/<@!?(\d{17,20})>|\b(\d{17,20})\b/g)].map((m) => m[1] ?? m[2]!);
}

const matchCmd: SlashCommand = {
  data: new SlashCommandBuilder().setName('match').setDescription('Matches melden (ELO/Siege/Niederlagen)')
    .addSubcommand((s) => boardOpt(s.setName('report').setDescription('Ergebnis melden'))
      .addUserOption((o: any) => o.setName('gewinner').setDescription('Gewinner (oder Spieler A bei Remis)').setRequired(true))
      .addUserOption((o: any) => o.setName('verlierer').setDescription('Verlierer (oder Spieler B bei Remis)').setRequired(true))
      .addStringOption((o: any) => o.setName('team_gewinner').setDescription('Weitere Gewinner-Teammitglieder (@Erwähnungen)'))
      .addStringOption((o: any) => o.setName('team_verlierer').setDescription('Weitere Verlierer-Teammitglieder (@Erwähnungen)'))
      .addBooleanOption((o: any) => o.setName('unentschieden').setDescription('Unentschieden?'))
      .addStringOption((o: any) => o.setName('ergebnis').setDescription('z. B. 3:1').setMaxLength(100)))
    .addSubcommand((s) => boardOpt(s.setName('history').setDescription('Letzte Matches'))
      .addUserOption((o: any) => o.setName('user').setDescription('Nur dieser Spieler')))
    .toJSON(),
  autocomplete: boardAutocomplete,
  async execute(i, ctx) {
    const board = await requireBoard(i);
    if (!board) return;
    if (i.options.getSubcommand() === 'history') {
      const user = i.options.getUser('user');
      const matches = await prisma.match.findMany({
        where: { boardId: board.id, status: 'CONFIRMED', ...(user ? { participants: { some: { userId: user.id } } } : {}) },
        include: { participants: true }, orderBy: { createdAt: 'desc' }, take: 10,
      });
      const lines = matches.map((m) => {
        const w = m.participants.filter((p) => p.team === m.winningTeam).map((p) => `<@${p.userId}>`).join(', ');
        const l = m.participants.filter((p) => p.team !== m.winningTeam).map((p) => `<@${p.userId}>`).join(', ');
        return `<t:${Math.floor(m.createdAt.getTime() / 1000)}:d> ${m.winningTeam === null ? `🤝 ${w || l}` : `🏆 ${w} vs ${l}`}${m.scoreText ? ` (${m.scoreText})` : ''}`;
      });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle(`📜 Matches – ${board.name}`).setDescription(clip(lines.join('\n') || 'Keine Matches.', 4000))], allowedMentions: { parse: [] } });
    }
    if (board.type === 'HIGHSCORE') return i.reply({ embeds: [errorEmbed('Highscore-Boards nutzen `/highscore`.')], flags: MessageFlags.Ephemeral });
    const winners = [i.options.getUser('gewinner', true).id, ...parseMentions(i.options.getString('team_gewinner'))];
    const losers = [i.options.getUser('verlierer', true).id, ...parseMentions(i.options.getString('team_verlierer'))];
    const draw = i.options.getBoolean('unentschieden') ?? false;
    const isMod = isBoardModerator(i.member, i.memberPermissions, board);
    if (!isMod && ![...winners, ...losers].includes(i.user.id)) return i.reply({ embeds: [errorEmbed('Du kannst nur eigene Matches melden.')], flags: MessageFlags.Ephemeral });
    let match;
    try {
      match = await reportMatch(board, i.user.id, [winners, losers], draw ? null : 0, i.options.getString('ergebnis'));
    } catch (err) {
      return i.reply({ embeds: [errorEmbed((err as Error).message)], flags: MessageFlags.Ephemeral });
    }
    if (!board.requireConfirmation || isMod) {
      const res = await confirmMatch(ctx, match.id, i.user.id);
      return i.reply({ embeds: [matchEmbed(board, res.match, res.deltas)], allowedMentions: { parse: [] } });
    }
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`scoreboards:mok:${match.id}`).setLabel('Bestätigen').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`scoreboards:mno:${match.id}`).setLabel('Ablehnen').setStyle(ButtonStyle.Danger),
    );
    const msg = await i.reply({ embeds: [matchEmbed(board, match)], components: [row], allowedMentions: { users: [...winners, ...losers] }, withResponse: true });
    await prisma.match.update({ where: { id: match.id }, data: { channelId: i.channelId, messageId: msg.resource?.message?.id ?? null } });
  },
};

const profile: SlashCommand = {
  data: new SlashCommandBuilder().setName('profile').setDescription('Spielerprofil & Statistiken')
    .addUserOption((o) => o.setName('user').setDescription('Spieler')).toJSON(),
  async execute(i) {
    const user = i.options.getUser('user') ?? i.user;
    const stats = await playerProfile(i.guildId!, user.id);
    const e = new EmbedBuilder().setColor(Colors.brand).setTitle(`👤 Profil von ${user.globalName ?? user.username}`).setThumbnail(user.displayAvatarURL());
    if (!stats.length) e.setDescription('Noch keine Einträge in Scoreboards.');
    for (const s of stats.slice(0, 24)) {
      const parts = [`Platz **#${s.place}**`, valueOf(s.board, s.entry)];
      if (s.board.type === 'ELO') parts.push(`Peak ${s.entry.peakRating}`);
      if (s.winRate !== null) parts.push(`Siegquote ${s.winRate} %`);
      if (s.entry.streak) parts.push(s.entry.streak > 0 ? `🔥 ${s.entry.streak} Siege in Folge` : `❄️ ${-s.entry.streak} Niederlagen in Folge`);
      e.addFields({ name: `${s.board.name}${s.board.game ? ` (${s.board.game})` : ''}`, value: parts.join('\n'), inline: true });
    }
    return i.reply({ embeds: [e] });
  },
};

const season: SlashCommand = {
  data: new SlashCommandBuilder().setName('season').setDescription('Saisons verwalten')
    .addSubcommand((s) => boardOpt(s.setName('end').setDescription('Saison beenden & neue starten (Admin)'))
      .addStringOption((o: any) => o.setName('name').setDescription('Name der neuen Saison').setMaxLength(60)))
    .addSubcommand((s) => boardOpt(s.setName('history').setDescription('Vergangene Saisons')))
    .toJSON(),
  autocomplete: boardAutocomplete,
  async execute(i, ctx) {
    const board = await requireBoard(i);
    if (!board) return;
    if (i.options.getSubcommand() === 'history') {
      const seasons = await prisma.season.findMany({ where: { boardId: board.id }, orderBy: { number: 'desc' }, take: 15 });
      const lines = seasons.map((s) => {
        const snap = (s.snapshot as { userId: string }[] | null) ?? [];
        const champ = snap[0] ? ` – 👑 <@${snap[0].userId}>` : '';
        return `**${s.name}** (#${s.number}) ${s.active ? '🟢 aktiv' : `<t:${Math.floor(s.startedAt.getTime() / 1000)}:d> – <t:${Math.floor((s.endedAt ?? s.startedAt).getTime() / 1000)}:d>`}${champ}`;
      });
      return i.reply({ embeds: [new EmbedBuilder().setColor(Colors.brand).setTitle(`📚 Saisons – ${board.name}`).setDescription(lines.join('\n') || '—').setFooter({ text: 'Historische Tabellen: /scoreboard show saison:<Nr>' })], allowedMentions: { parse: [] } });
    }
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply({ embeds: [errorEmbed('Nur Admins (Server verwalten).')], flags: MessageFlags.Ephemeral });
    await i.deferReply();
    const res = await endSeason(ctx, board, i.options.getString('name') ?? undefined);
    const podium = res.snapshot.slice(0, 3).map((s, idx) => `${['🥇', '🥈', '🥉'][idx]} <@${s.userId}>`).join('\n') || 'Keine Teilnehmer.';
    return i.editReply({ embeds: [new EmbedBuilder().setColor(Colors.success).setTitle(`🏁 ${res.ended.name} beendet!`).setDescription(`${podium}\n\n**${res.next.name}** hat begonnen.`)], allowedMentions: { parse: [] } });
  },
};

const tournament: SlashCommand = {
  data: new SlashCommandBuilder().setName('tournament').setDescription('Turniere (K.-o.-System)')
    .addSubcommand((s) => s.setName('create').setDescription('Turnier anlegen (Admin)')
      .addStringOption((o) => o.setName('name').setDescription('Name').setRequired(true).setMaxLength(80))
      .addStringOption((o) => o.setName('spiel').setDescription('Spiel').setMaxLength(60))
      .addIntegerOption((o) => o.setName('max').setDescription('Max. Spieler').setMinValue(2).setMaxValue(128))
      .addStringOption((o) => o.setName('board').setDescription('Ergebnisse in dieses Scoreboard übernehmen').setAutocomplete(true)))
    .addSubcommand((s) => s.setName('start').setDescription('Anmeldung schließen & Turnierbaum erzeugen')
      .addStringOption((o) => o.setName('turnier').setDescription('Turnier').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('win').setDescription('Sieger eines Matches eintragen')
      .addStringOption((o) => o.setName('turnier').setDescription('Turnier').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('sieger').setDescription('Sieger').setRequired(true)))
    .addSubcommand((s) => s.setName('show').setDescription('Turnierbaum anzeigen')
      .addStringOption((o) => o.setName('turnier').setDescription('Turnier').setRequired(true).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('cancel').setDescription('Turnier abbrechen')
      .addStringOption((o) => o.setName('turnier').setDescription('Turnier').setRequired(true).setAutocomplete(true)))
    .toJSON(),
  autocomplete: boardAutocomplete,
  async execute(i, ctx) {
    const sub = i.options.getSubcommand();
    const guildId = i.guildId!;
    const isAdmin = i.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
    if (sub === 'create') {
      if (!isAdmin) return i.reply({ embeds: [errorEmbed('Nur Admins (Server verwalten).')], flags: MessageFlags.Ephemeral });
      const boardRaw = i.options.getString('board');
      const board = boardRaw ? await findBoard(guildId, boardRaw) : null;
      if (boardRaw && !board) return i.reply({ embeds: [errorEmbed('Scoreboard nicht gefunden.')], flags: MessageFlags.Ephemeral });
      await ensureGuild(guildId);
      const t = await prisma.tournament.create({ data: { guildId, name: i.options.getString('name', true), game: i.options.getString('spiel') ?? board?.game ?? '', maxPlayers: i.options.getInteger('max') ?? 16, channelId: i.channelId, createdBy: i.user.id, boardId: board?.id ?? null } });
      await i.reply({ embeds: [successEmbed(`Turnier **${t.name}** angelegt – Anmeldung ist offen.`)], flags: MessageFlags.Ephemeral });
      return refreshTournamentMessage(ctx, (await getTournament(guildId, t.id))!);
    }
    const t = await getTournament(guildId, i.options.getString('turnier', true));
    if (!t) return i.reply({ embeds: [errorEmbed('Turnier nicht gefunden.')], flags: MessageFlags.Ephemeral });
    if (sub === 'show') return i.reply({ embeds: [tournamentEmbed(t)], allowedMentions: { parse: [] } });
    const board = t.boardId ? await prisma.scoreboard.findUnique({ where: { id: t.boardId } }) : null;
    if (!isBoardModerator(i.member, i.memberPermissions, board)) return i.reply({ embeds: [errorEmbed('Nur Moderatoren.')], flags: MessageFlags.Ephemeral });
    try {
      if (sub === 'start') {
        await startTournament(t);
        await refreshTournamentMessage(ctx, (await getTournament(guildId, t.id))!);
        return i.reply({ embeds: [successEmbed('Turnier gestartet! Turnierbaum wurde erzeugt.')], flags: MessageFlags.Ephemeral });
      }
      if (sub === 'cancel') {
        await prisma.tournament.update({ where: { id: t.id }, data: { status: 'CANCELLED' } });
        await refreshTournamentMessage(ctx, (await getTournament(guildId, t.id))!);
        return i.reply({ embeds: [successEmbed('Turnier abgebrochen.')], flags: MessageFlags.Ephemeral });
      }
      if (sub === 'win') {
        const winner = i.options.getUser('sieger', true);
        const open = t.matches.find((m) => !m.winnerId && m.player1Id && m.player2Id && (m.player1Id === winner.id || m.player2Id === winner.id));
        if (!open) return i.reply({ embeds: [errorEmbed('Kein offenes Match mit diesem Spieler.')], flags: MessageFlags.Ephemeral });
        const res = await reportTournamentWinner(ctx, t, open.round, open.slot, winner.id, i.user.id);
        await refreshTournamentMessage(ctx, (await getTournament(guildId, t.id))!);
        return i.reply({ embeds: [successEmbed(res.finished ? `🏆 <@${winner.id}> gewinnt das Turnier **${t.name}**!` : `${winner} kommt weiter.`)] });
      }
    } catch (err) {
      return i.reply({ embeds: [errorEmbed((err as Error).message)], flags: MessageFlags.Ephemeral });
    }
  },
};

async function handleComponent(i: ComponentInteraction, ctx: BotContext) {
  if (!i.isButton() || !i.inGuild()) return;
  const [, action, id, a, b] = i.customId.split(':');
  if (action === 'lb') {
    const board = await prisma.scoreboard.findFirst({ where: { id, guildId: i.guildId } });
    if (!board) return i.reply({ embeds: [errorEmbed('Board existiert nicht mehr.')], flags: MessageFlags.Ephemeral });
    const res = await leaderboardEmbed(board, { page: Number(a) || 0, seasonId: b || undefined });
    return i.update({ embeds: [res.embed], components: lbComponents(board.id, res.page, res.pages, b || undefined) });
  }
  if (action === 'tjoin' || action === 'tleave') {
    const t = await getTournament(i.guildId, id!);
    if (!t || t.status !== 'REGISTRATION') return i.reply({ embeds: [errorEmbed('Anmeldung geschlossen.')], flags: MessageFlags.Ephemeral });
    if (action === 'tjoin') {
      if (t.players.some((p) => p.userId === i.user.id)) return i.reply({ embeds: [errorEmbed('Du bist bereits angemeldet.')], flags: MessageFlags.Ephemeral });
      if (t.players.length >= t.maxPlayers) return i.reply({ embeds: [errorEmbed('Das Turnier ist voll.')], flags: MessageFlags.Ephemeral });
      await prisma.tournamentPlayer.create({ data: { tournamentId: t.id, userId: i.user.id } });
    } else {
      await prisma.tournamentPlayer.deleteMany({ where: { tournamentId: t.id, userId: i.user.id } });
    }
    const fresh = (await getTournament(i.guildId, t.id))!;
    await i.update({ embeds: [tournamentEmbed(fresh)] });
    ctx.bus.publish(i.guildId, 'scoreboards:tournament', { tournamentId: t.id });
    return;
  }
  if (action === 'mok' || action === 'mno') {
    const match = await prisma.match.findUnique({ where: { id }, include: { board: true, participants: true } });
    if (!match || match.board.guildId !== i.guildId) return i.reply({ embeds: [errorEmbed('Match nicht gefunden.')], flags: MessageFlags.Ephemeral });
    const reporterTeam = match.participants.find((p) => p.userId === match.reportedBy)?.team;
    const isOpponent = match.board.opponentCanConfirm && match.participants.some((p) => p.userId === i.user.id && p.team !== reporterTeam);
    if (!isBoardModerator(i.member, i.memberPermissions, match.board) && !isOpponent) {
      return i.reply({ embeds: [errorEmbed('Nur Moderatoren können Ergebnisse bestätigen.')], flags: MessageFlags.Ephemeral });
    }
    if (match.status !== 'PENDING') return i.reply({ embeds: [errorEmbed('Bereits bearbeitet.')], flags: MessageFlags.Ephemeral });
    if (action === 'mno') {
      const r = await rejectMatch(match.id, i.user.id);
      return i.update({ embeds: [matchEmbed(match.board, { ...match, ...r!, participants: match.participants })], components: [] });
    }
    const res = await confirmMatch(ctx, match.id, i.user.id);
    return i.update({ embeds: [matchEmbed(match.board, res.match, res.deltas)], components: [] });
  }
  if (action === 'hok' || action === 'hno') {
    const subm = await prisma.scoreSubmission.findUnique({ where: { id }, include: { board: true } });
    if (!subm || subm.board.guildId !== i.guildId) return i.reply({ embeds: [errorEmbed('Einreichung nicht gefunden.')], flags: MessageFlags.Ephemeral });
    if (!isBoardModerator(i.member, i.memberPermissions, subm.board)) return i.reply({ embeds: [errorEmbed('Nur Moderatoren.')], flags: MessageFlags.Ephemeral });
    if (subm.status !== 'PENDING') return i.reply({ embeds: [errorEmbed('Bereits bearbeitet.')], flags: MessageFlags.Ephemeral });
    const ok = action === 'hok';
    await prisma.scoreSubmission.update({ where: { id: subm.id }, data: { status: ok ? 'CONFIRMED' : 'REJECTED', reviewedBy: i.user.id } });
    let text = `❌ Abgelehnt von <@${i.user.id}>`;
    if (ok) {
      const r = await applyHighscore(ctx, subm.board, subm.userId, subm.value, i.user.id);
      text = `✅ Bestätigt von <@${i.user.id}>${r.better ? ' – **neuer Highscore!**' : ' (kein neuer Bestwert)'}`;
    }
    const e = EmbedBuilder.from(i.message.embeds[0]!).setColor(ok ? Colors.success : Colors.error).setDescription(`<@${subm.userId}> meldet **${subm.value}**\n${text}`);
    return i.update({ embeds: [e], components: [] });
  }
}

export const scoreboardsModule: BotModule<z.infer<typeof scoreboardsConfigSchema>> = {
  name: 'scoreboards',
  displayName: 'Scoreboards',
  description: 'Ranglisten mit Punkten, ELO & Highscores, Saisons, Turniere, Spielerprofile und Belohnungen.',
  toggleable: true,
  defaultEnabled: true,
  configSchema: scoreboardsConfigSchema,
  commands: [scoreboard, points, highscore, matchCmd, profile, season, tournament],
  handleComponent,
  tasks: [{
    name: 'placement-rewards',
    intervalMs: 15 * 60_000,
    async run(ctx) {
      const boards = await prisma.scoreboard.findMany({ where: { rewards: { some: {} } } });
      for (const b of boards) {
        if (!ctx.client.guilds.cache.has(b.guildId) || !(await ctx.settings.isEnabled(b.guildId, 'scoreboards'))) continue;
        await syncPlacementRewards(ctx, b);
      }
    },
  }],
};

export { touchBoard };
