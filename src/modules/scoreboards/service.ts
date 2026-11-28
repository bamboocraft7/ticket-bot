import type { Scoreboard, ScoreEntry, Season } from '@prisma/client';
import { EmbedBuilder } from 'discord.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import type { BotContext } from '../../core/types.js';
import { Colors, clip } from '../../lib/embeds.js';
import { canManageRole } from '../../lib/permissions.js';
import { compareEntries, isBetterScore, teamEloDeltas } from './elo.js';

export const TYPE_LABEL = { POINTS: 'Punkte', ELO: 'ELO-Rating', HIGHSCORE: 'Highscore' } as const;

export async function findBoard(guildId: string, idOrName: string) {
  return prisma.scoreboard.findFirst({ where: { guildId, OR: [{ id: idOrName }, { name: { equals: idOrName, mode: 'insensitive' } }] } });
}

export async function createBoard(guildId: string, data: { name: string; type: Scoreboard['type']; game?: string; description?: string; requireConfirmation?: boolean; startingRating?: number; kFactor?: number; lowerIsBetter?: boolean }) {
  await ensureGuild(guildId);
  return prisma.$transaction(async (tx) => {
    const board = await tx.scoreboard.create({ data: { guildId, ...data, game: data.game ?? '', description: data.description ?? '' } });
    await tx.season.create({ data: { boardId: board.id, number: 1, name: 'Saison 1' } });
    return board;
  });
}

export async function activeSeason(boardId: string): Promise<Season> {
  const s = await prisma.season.findFirst({ where: { boardId, active: true }, orderBy: { number: 'desc' } });
  if (s) return s;
  const last = await prisma.season.findFirst({ where: { boardId }, orderBy: { number: 'desc' } });
  const n = (last?.number ?? 0) + 1;
  return prisma.season.create({ data: { boardId, number: n, name: `Saison ${n}` } });
}

export async function getEntry(board: Scoreboard, seasonId: string, userId: string): Promise<ScoreEntry> {
  return prisma.scoreEntry.upsert({
    where: { seasonId_userId: { seasonId, userId } },
    create: { boardId: board.id, seasonId, userId, rating: board.startingRating, peakRating: board.startingRating },
    update: {},
  });
}

/** Sortierte Rangliste einer Saison. */
export async function standings(board: Scoreboard, seasonId?: string, limit = 100) {
  const sid = seasonId ?? (await activeSeason(board.id)).id;
  const entries = await prisma.scoreEntry.findMany({ where: { seasonId: sid } });
  const relevant = board.type === 'HIGHSCORE' ? entries.filter((e) => e.highscore !== null) : entries;
  return relevant.sort(compareEntries(board.type, board.lowerIsBetter)).slice(0, limit);
}

export function valueOf(board: Scoreboard, e: ScoreEntry): string {
  if (board.type === 'ELO') return `**${e.rating}** ELO • ${e.wins}S/${e.losses}N${e.draws ? `/${e.draws}U` : ''}`;
  if (board.type === 'HIGHSCORE') return `**${e.highscore?.toLocaleString('de-DE')}**`;
  return `**${e.points.toLocaleString('de-DE')}** Punkte${e.wins + e.losses ? ` • ${e.wins}S/${e.losses}N` : ''}`;
}

export async function leaderboardEmbed(board: Scoreboard, opts: { seasonId?: string; page?: number; perPage?: number; title?: string } = {}) {
  const season = opts.seasonId ? await prisma.season.findUnique({ where: { id: opts.seasonId } }) : await activeSeason(board.id);
  const rows = await standings(board, season!.id, 100);
  const per = opts.perPage ?? 10;
  const page = Math.max(0, Math.min(opts.page ?? 0, Math.max(0, Math.ceil(rows.length / per) - 1)));
  const medal = (n: number) => (n === 1 ? '🥇' : n === 2 ? '🥈' : n === 3 ? '🥉' : `\`${String(n).padStart(2, ' ')}.\``);
  const slice = rows.slice(page * per, page * per + per);
  return {
    embed: new EmbedBuilder().setColor(Colors.brand)
      .setTitle(clip(opts.title ?? `🏆 ${board.name}${board.game ? ` – ${board.game}` : ''}`, 256))
      .setDescription(clip(slice.length ? slice.map((e, idx) => `${medal(page * per + idx + 1)} <@${e.userId}> – ${valueOf(board, e)}`).join('\n') : 'Noch keine Einträge.', 4000))
      .setFooter({ text: `${season!.name} • ${TYPE_LABEL[board.type]} • Seite ${page + 1}/${Math.max(1, Math.ceil(rows.length / per))}` })
      .setTimestamp(),
    page, pages: Math.max(1, Math.ceil(rows.length / per)),
  };
}

// ───────── Punkte & Highscores ─────────

export async function adjustPoints(ctx: BotContext, board: Scoreboard, userId: string, actorId: string, mode: 'add' | 'remove' | 'set', amount: number, reason = '') {
  const season = await activeSeason(board.id);
  const entry = await getEntry(board, season.id, userId);
  const points = mode === 'set' ? amount : mode === 'add' ? entry.points + amount : entry.points - amount;
  await prisma.$transaction([
    prisma.scoreEntry.update({ where: { id: entry.id }, data: { points } }),
    prisma.scoreLog.create({ data: { boardId: board.id, userId, actorId, delta: points - entry.points, reason } }),
  ]);
  touchBoard(ctx, board);
  return points;
}

export async function applyHighscore(ctx: BotContext, board: Scoreboard, userId: string, value: number, actorId: string) {
  const season = await activeSeason(board.id);
  const entry = await getEntry(board, season.id, userId);
  const better = isBetterScore(value, entry.highscore, board.lowerIsBetter);
  if (better) {
    await prisma.scoreEntry.update({ where: { id: entry.id }, data: { highscore: value } });
    await prisma.scoreLog.create({ data: { boardId: board.id, userId, actorId, delta: value, reason: 'Neuer Highscore' } });
    touchBoard(ctx, board);
  }
  return { better, previous: entry.highscore };
}

// ───────── Matches ─────────

export async function reportMatch(board: Scoreboard, reporterId: string, teams: string[][], winningTeam: number | null, scoreText?: string | null) {
  const all = teams.flat();
  if (new Set(all).size !== all.length) throw new Error('Ein Spieler darf nur in einem Team sein.');
  if (teams.length < 2 || teams.some((t) => t.length === 0)) throw new Error('Mindestens zwei Teams mit Spielern nötig.');
  const season = await activeSeason(board.id);
  return prisma.match.create({
    data: {
      boardId: board.id, seasonId: season.id, reportedBy: reporterId, winningTeam, scoreText: scoreText ?? null,
      participants: { create: teams.flatMap((t, idx) => t.map((userId) => ({ userId, team: idx }))) },
    },
    include: { participants: true },
  });
}

/** Bestätigt ein Match und verbucht ELO / Siege / Niederlagen (transaktional, idempotent). */
export async function confirmMatch(ctx: BotContext, matchId: string, confirmerId: string) {
  const result = await prisma.$transaction(async (tx) => {
    const match = await tx.match.findUnique({ where: { id: matchId }, include: { participants: true, board: true } });
    if (!match) throw new Error('Match nicht gefunden');
    if (match.status !== 'PENDING') return { match, deltas: new Map<string, number>(), already: true };
    const board = match.board;
    const entries = new Map<string, ScoreEntry>();
    for (const p of match.participants) {
      const e = await tx.scoreEntry.upsert({
        where: { seasonId_userId: { seasonId: match.seasonId, userId: p.userId } },
        create: { boardId: board.id, seasonId: match.seasonId, userId: p.userId, rating: board.startingRating, peakRating: board.startingRating },
        update: {},
      });
      entries.set(p.userId, e);
    }
    const teamRatings = new Map<number, number[]>();
    for (const p of match.participants) {
      if (!teamRatings.has(p.team)) teamRatings.set(p.team, []);
      teamRatings.get(p.team)!.push(entries.get(p.userId)!.rating);
    }
    const teamDeltas = board.type === 'ELO' ? teamEloDeltas(teamRatings, match.winningTeam, board.kFactor) : new Map<number, number>();
    const deltas = new Map<string, number>();
    for (const p of match.participants) {
      const e = entries.get(p.userId)!;
      const won = match.winningTeam === p.team;
      const draw = match.winningTeam === null;
      const delta = teamDeltas.get(p.team) ?? 0;
      const rating = e.rating + delta;
      const pointGain = board.type === 'POINTS' ? (won ? 3 : draw ? 1 : 0) : 0;
      deltas.set(p.userId, board.type === 'ELO' ? delta : pointGain);
      await tx.scoreEntry.update({
        where: { id: e.id },
        data: {
          rating, peakRating: Math.max(e.peakRating, rating), points: { increment: pointGain },
          wins: { increment: won ? 1 : 0 }, losses: { increment: !won && !draw ? 1 : 0 }, draws: { increment: draw ? 1 : 0 },
          streak: draw ? 0 : won ? (e.streak > 0 ? e.streak + 1 : 1) : (e.streak < 0 ? e.streak - 1 : -1),
        },
      });
      await tx.matchParticipant.update({ where: { matchId_userId: { matchId, userId: p.userId } }, data: { ratingDelta: deltas.get(p.userId) } });
    }
    const updated = await tx.match.update({ where: { id: matchId }, data: { status: 'CONFIRMED', confirmedBy: confirmerId, resolvedAt: new Date() }, include: { participants: true, board: true } });
    return { match: updated, deltas, already: false };
  }, { isolationLevel: 'Serializable' });
  if (!result.already) touchBoard(ctx, result.match.board);
  return result;
}

export async function rejectMatch(matchId: string, reviewerId: string) {
  const m = await prisma.match.findUnique({ where: { id: matchId } });
  if (!m || m.status !== 'PENDING') return null;
  return prisma.match.update({ where: { id: matchId }, data: { status: 'REJECTED', confirmedBy: reviewerId, resolvedAt: new Date() } });
}

export function matchEmbed(board: Scoreboard, match: Awaited<ReturnType<typeof reportMatch>> & { status: string }, deltas?: Map<string, number>) {
  const teams = new Map<number, string[]>();
  for (const p of match.participants) {
    if (!teams.has(p.team)) teams.set(p.team, []);
    const d = deltas?.get(p.userId) ?? p.ratingDelta;
    teams.get(p.team)!.push(`<@${p.userId}>${d != null && board.type !== 'HIGHSCORE' ? ` (${d >= 0 ? '+' : ''}${d})` : ''}`);
  }
  const statusText = match.status === 'PENDING' ? '⏳ Wartet auf Bestätigung' : match.status === 'CONFIRMED' ? '✅ Bestätigt' : '❌ Abgelehnt';
  const e = new EmbedBuilder().setColor(match.status === 'CONFIRMED' ? Colors.success : match.status === 'REJECTED' ? Colors.error : Colors.warn)
    .setTitle(`⚔️ Match – ${board.name}`)
    .setDescription(`${statusText}${match.scoreText ? `\n**Ergebnis:** ${clip(match.scoreText, 200)}` : ''}`)
    .setFooter({ text: `Match-ID: ${match.id}` }).setTimestamp(match.createdAt);
  for (const [t, players] of [...teams.entries()].sort((a, b) => a[0] - b[0])) {
    const label = match.winningTeam === null ? `🤝 Team ${t + 1}` : match.winningTeam === t ? `🏆 Sieger (Team ${t + 1})` : `Team ${t + 1}`;
    e.addFields({ name: label, value: clip(players.join('\n'), 1024), inline: true });
  }
  return e;
}

// ───────── Saisons & Belohnungen ─────────

export async function endSeason(ctx: BotContext, board: Scoreboard, newName?: string) {
  const current = await activeSeason(board.id);
  const top = await standings(board, current.id, 100);
  const snapshot = top.map((e, idx) => ({ place: idx + 1, userId: e.userId, points: e.points, rating: e.rating, highscore: e.highscore, wins: e.wins, losses: e.losses, draws: e.draws }));
  await syncPlacementRewards(ctx, board, current.id);
  const next = await prisma.$transaction(async (tx) => {
    await tx.season.update({ where: { id: current.id }, data: { active: false, endedAt: new Date(), snapshot } });
    return tx.season.create({ data: { boardId: board.id, number: current.number + 1, name: newName || `Saison ${current.number + 1}` } });
  });
  touchBoard(ctx, board);
  ctx.bus.publish(board.guildId, 'scoreboards:season', { boardId: board.id, ended: current.id, started: next.id });
  return { ended: current, next, snapshot };
}

/** Vergibt Platzierungs-Rollen (z. B. Platz 1 → "Champion") und entzieht sie früheren Inhabern. */
export async function syncPlacementRewards(ctx: BotContext, board: Scoreboard, seasonId?: string) {
  const rewards = await prisma.placementReward.findMany({ where: { boardId: board.id } });
  if (!rewards.length) return;
  const guild = ctx.client.guilds.cache.get(board.guildId);
  if (!guild) return;
  const rows = await standings(board, seasonId, 100);
  const me = guild.members.me;
  for (const r of rewards) {
    if (!canManageRole(me, r.roleId)) continue;
    const should = new Set(rows.slice(r.fromPlace - 1, r.toPlace).map((e) => e.userId));
    const role = guild.roles.cache.get(r.roleId);
    if (!role) continue;
    for (const m of role.members.values()) if (!should.has(m.id)) await m.roles.remove(role, `Platzierung ${board.name} verloren`).catch(() => {});
    for (const uid of should) {
      if (role.members.has(uid)) continue;
      const m = await guild.members.fetch(uid).catch(() => null);
      await m?.roles.add(role, `Platzierung ${r.fromPlace}-${r.toPlace} in ${board.name}`).catch(() => {});
    }
  }
}

// ───────── Öffentliche, automatisch aktualisierte Leaderboards ─────────

const boardTimers = new Map<string, NodeJS.Timeout>();

/** Markiert ein Board als geändert; das öffentliche Leaderboard wird gebündelt (max. alle 5 s) aktualisiert. */
export function touchBoard(ctx: BotContext, board: Scoreboard) {
  ctx.bus.publish(board.guildId, 'scoreboards:updated', { boardId: board.id });
  if (!board.publicChannelId) return;
  if (boardTimers.has(board.id)) return;
  boardTimers.set(board.id, setTimeout(() => {
    boardTimers.delete(board.id);
    updatePublicBoard(ctx, board.id).catch((err) => ctx.logger.warn({ err }, 'Öffentliches Leaderboard nicht aktualisiert'));
  }, 5000));
}

export async function updatePublicBoard(ctx: BotContext, boardId: string) {
  const board = await prisma.scoreboard.findUnique({ where: { id: boardId } });
  if (!board?.publicChannelId) return;
  const ch = await ctx.client.channels.fetch(board.publicChannelId).catch(() => null);
  if (!ch || ch.isDMBased() || !ch.isTextBased()) return;
  const { embed } = await leaderboardEmbed(board, { perPage: board.publicSize, title: `🏆 ${board.name} – Top ${board.publicSize}` });
  const msg = board.publicMessageId ? await ch.messages.fetch(board.publicMessageId).catch(() => null) : null;
  if (msg) await msg.edit({ embeds: [embed] });
  else {
    const sent = await ch.send({ embeds: [embed], allowedMentions: { parse: [] } });
    await prisma.scoreboard.update({ where: { id: board.id }, data: { publicMessageId: sent.id } });
  }
}

/** Spielerprofil über alle Boards eines Servers. */
export async function playerProfile(guildId: string, userId: string) {
  const boards = await prisma.scoreboard.findMany({ where: { guildId }, include: { seasons: { where: { active: true } } } });
  const out = [];
  for (const b of boards) {
    const s = b.seasons[0];
    if (!s) continue;
    const entry = await prisma.scoreEntry.findUnique({ where: { seasonId_userId: { seasonId: s.id, userId } } });
    if (!entry) continue;
    const rows = await standings(b, s.id, 10_000);
    const place = rows.findIndex((r) => r.userId === userId) + 1;
    const matches = entry.wins + entry.losses + entry.draws;
    out.push({ board: b, entry, place, winRate: matches ? Math.round((entry.wins / matches) * 100) : null });
  }
  return out;
}
