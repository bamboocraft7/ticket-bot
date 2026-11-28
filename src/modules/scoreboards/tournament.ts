import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import type { Tournament, TournamentMatch, TournamentPlayer } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import type { BotContext } from '../../core/types.js';
import { Colors, clip } from '../../lib/embeds.js';
import { advance, generateBracket, roundName, totalRounds, type BracketMatch } from './bracket.js';
import { adjustPoints, confirmMatch, reportMatch } from './service.js';

type Full = Tournament & { players: TournamentPlayer[]; matches: TournamentMatch[] };

export async function getTournament(guildId: string, id: string): Promise<Full | null> {
  return prisma.tournament.findFirst({ where: { id, guildId }, include: { players: { orderBy: { joinedAt: 'asc' } }, matches: { orderBy: [{ round: 'asc' }, { slot: 'asc' }] } } });
}

const STATUS = { REGISTRATION: '📝 Anmeldung offen', RUNNING: '⚔️ Läuft', FINISHED: '🏁 Beendet', CANCELLED: '🚫 Abgebrochen' } as const;

export function tournamentEmbed(t: Full) {
  const e = new EmbedBuilder().setColor(Colors.brand).setTitle(clip(`🏟️ ${t.name}${t.game ? ` – ${t.game}` : ''}`, 256))
    .setDescription(`${STATUS[t.status]} • ${t.players.length}/${t.maxPlayers} Spieler${t.winnerId ? `\n\n👑 **Sieger:** <@${t.winnerId}>` : ''}`)
    .setFooter({ text: `Turnier-ID: ${t.id}` });
  if (t.status === 'REGISTRATION') {
    e.addFields({ name: 'Teilnehmer', value: clip(t.players.map((p) => `<@${p.userId}>`).join(', ') || '—', 1024) });
  } else if (t.matches.length) {
    const total = totalRounds(t.matches as BracketMatch[]);
    for (let r = 1; r <= total && e.data.fields?.length !== 25; r++) {
      const lines = t.matches.filter((m) => m.round === r).map((m) => {
        const p = (id: string | null) => (id ? (m.winnerId === id ? `**<@${id}>** ✅` : `<@${id}>`) : m.round === 1 ? '*Freilos*' : '*offen*');
        return `\`${m.slot + 1}\` ${p(m.player1Id)} vs ${p(m.player2Id)}`;
      });
      e.addFields({ name: roundName(r, total), value: clip(lines.join('\n'), 1024) });
    }
  }
  return e;
}

export function tournamentButtons(t: Full) {
  if (t.status !== 'REGISTRATION') return [];
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`scoreboards:tjoin:${t.id}`).setLabel('Teilnehmen').setStyle(ButtonStyle.Success).setEmoji('✋'),
    new ButtonBuilder().setCustomId(`scoreboards:tleave:${t.id}`).setLabel('Abmelden').setStyle(ButtonStyle.Secondary),
  )];
}

export async function refreshTournamentMessage(ctx: BotContext, t: Full) {
  const ch = await ctx.client.channels.fetch(t.channelId).catch(() => null);
  if (!ch || ch.isDMBased() || !ch.isTextBased()) return;
  const payload = { embeds: [tournamentEmbed(t)], components: tournamentButtons(t) };
  const msg = t.messageId ? await ch.messages.fetch(t.messageId).catch(() => null) : null;
  if (msg) await msg.edit(payload);
  else {
    const sent = await ch.send(payload);
    await prisma.tournament.update({ where: { id: t.id }, data: { messageId: sent.id } });
  }
  ctx.bus.publish(t.guildId, 'scoreboards:tournament', { tournamentId: t.id });
}

/** Startet das Turnier: Seeds nach aktuellem Board-Rating (falls vorhanden), sonst Anmeldereihenfolge. */
export async function startTournament(t: Full) {
  if (t.status !== 'REGISTRATION') throw new Error('Turnier läuft bereits oder ist beendet.');
  if (t.players.length < 2) throw new Error('Mindestens 2 Teilnehmer nötig.');
  let order = t.players.map((p) => p.userId);
  if (t.boardId) {
    const season = await prisma.season.findFirst({ where: { boardId: t.boardId, active: true } });
    if (season) {
      const entries = await prisma.scoreEntry.findMany({ where: { seasonId: season.id, userId: { in: order } } });
      const score = new Map(entries.map((e) => [e.userId, e.rating * 1000 + e.points]));
      order = [...order].sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0));
    }
  }
  const bracket = generateBracket(order);
  await prisma.$transaction([
    prisma.tournamentMatch.deleteMany({ where: { tournamentId: t.id } }),
    prisma.tournamentMatch.createMany({ data: bracket.map((m) => ({ tournamentId: t.id, ...m })) }),
    ...order.map((uid, idx) => prisma.tournamentPlayer.update({ where: { tournamentId_userId: { tournamentId: t.id, userId: uid } }, data: { seed: idx + 1 } })),
    prisma.tournament.update({ where: { id: t.id }, data: { status: 'RUNNING' } }),
  ]);
}

/** Trägt einen Sieger ein, schiebt ihn weiter und schließt ggf. das Turnier ab. */
export async function reportTournamentWinner(ctx: BotContext, t: Full, round: number, slot: number, winnerId: string, actorId: string) {
  if (t.status !== 'RUNNING') throw new Error('Das Turnier läuft nicht.');
  const matches: BracketMatch[] = t.matches.map((m) => ({ round: m.round, slot: m.slot, player1Id: m.player1Id, player2Id: m.player2Id, winnerId: m.winnerId }));
  const m = matches.find((x) => x.round === round && x.slot === slot);
  if (!m) throw new Error('Match nicht gefunden.');
  if (m.winnerId) throw new Error('Für dieses Match ist bereits ein Sieger eingetragen.');
  if (!m.player1Id || !m.player2Id) throw new Error('Das Match ist noch nicht vollständig besetzt.');
  const loserId = m.player1Id === winnerId ? m.player2Id : m.player1Id;
  const next = advance(matches, round, slot, winnerId);
  await prisma.tournamentMatch.update({ where: { tournamentId_round_slot: { tournamentId: t.id, round, slot } }, data: { winnerId } });
  if (next) {
    await prisma.tournamentMatch.update({ where: { tournamentId_round_slot: { tournamentId: t.id, round: next.round, slot: next.slot } }, data: { player1Id: next.player1Id, player2Id: next.player2Id } });
  }
  // Ergebnis ins verknüpfte Scoreboard übernehmen
  if (t.boardId) {
    const board = await prisma.scoreboard.findUnique({ where: { id: t.boardId } });
    if (board?.type === 'ELO' && loserId) {
      const match = await reportMatch(board, actorId, [[winnerId], [loserId]], 0, `Turnier ${t.name}`);
      await confirmMatch(ctx, match.id, actorId);
    }
  }
  const total = totalRounds(matches);
  if (round === total) {
    await prisma.tournament.update({ where: { id: t.id }, data: { status: 'FINISHED', winnerId } });
    if (t.boardId) {
      const board = await prisma.scoreboard.findUnique({ where: { id: t.boardId } });
      if (board?.type === 'POINTS') {
        await adjustPoints(ctx, board, winnerId, actorId, 'add', 10, `Turniersieg ${t.name}`);
        if (loserId) await adjustPoints(ctx, board, loserId, actorId, 'add', 6, `Turnierfinale ${t.name}`);
        const semis = matches.filter((x) => x.round === total - 1).map((x) => (x.winnerId === x.player1Id ? x.player2Id : x.player1Id)).filter(Boolean) as string[];
        for (const s of semis) await adjustPoints(ctx, board, s, actorId, 'add', 3, `Turnier-Halbfinale ${t.name}`);
      }
    }
    return { finished: true, winnerId };
  }
  return { finished: false, next };
}
