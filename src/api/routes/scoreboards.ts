import { Router } from 'express';
import { z } from 'zod';
import type { Bot } from '../../bot.js';
import type { AppConfig } from '../../config.js';
import { prisma } from '../../lib/prisma.js';
import { audit, requireGuild } from '../access.js';
import {
  adjustPoints, applyHighscore, confirmMatch, createBoard, endSeason, rejectMatch, reportMatch, standings,
  syncPlacementRewards, updatePublicBoard,
} from '../../modules/scoreboards/service.js';
import { HttpError, assertChannel, assertRole, g, notFound, snowflake } from './util.js';

const boardBody = z.object({
  name: z.string().min(1).max(60),
  type: z.enum(['POINTS', 'ELO', 'HIGHSCORE']),
  game: z.string().max(60).default(''),
  description: z.string().max(500).default(''),
  requireConfirmation: z.boolean().default(true),
  startingRating: z.number().int().min(0).max(5000).default(1000),
  kFactor: z.number().int().min(1).max(200).default(32),
  lowerIsBetter: z.boolean().default(false),
  publicChannelId: snowflake.nullable().default(null),
  publicSize: z.number().int().min(3).max(25).default(10),
  moderatorRoleId: snowflake.nullable().default(null),
  opponentCanConfirm: z.boolean().default(false),
});

export function scoreboardsRouter(bot: Bot, cfg: AppConfig) {
  const r = Router({ mergeParams: true });
  const view = requireGuild(bot, cfg, 'VIEWER');
  const edit = requireGuild(bot, cfg, 'EDITOR');

  const board = async (req: any) => {
    const b = await prisma.scoreboard.findFirst({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    if (!b) notFound('Scoreboard');
    return b;
  };

  r.get('/', view, async (req, res) => {
    res.json(await prisma.scoreboard.findMany({
      where: { guildId: g(req).guild.id }, orderBy: { createdAt: 'asc' },
      include: { seasons: { orderBy: { number: 'desc' } }, rewards: true, _count: { select: { matches: true } } },
    }));
  });

  r.post('/', edit, async (req, res) => {
    const body = boardBody.parse(req.body);
    assertChannel(g(req), body.publicChannelId);
    assertRole(g(req), body.moderatorRoleId);
    if (await prisma.scoreboard.findFirst({ where: { guildId: g(req).guild.id, name: { equals: body.name, mode: 'insensitive' } } })) throw new HttpError(409, 'Name bereits vergeben');
    const { publicChannelId, publicSize, moderatorRoleId, opponentCanConfirm, ...base } = body;
    const b = await createBoard(g(req).guild.id, base);
    const updated = await prisma.scoreboard.update({ where: { id: b.id }, data: { publicChannelId, publicSize, moderatorRoleId, opponentCanConfirm } });
    if (publicChannelId) await updatePublicBoard(bot.ctx, b.id).catch(() => {});
    await audit(g(req), 'scoreboard.create', { id: b.id, name: b.name });
    res.status(201).json(updated);
  });

  r.patch('/:id', edit, async (req, res) => {
    const b = await board(req);
    const body = boardBody.partial().omit({ type: true }).parse(req.body);
    assertChannel(g(req), body.publicChannelId);
    assertRole(g(req), body.moderatorRoleId);
    const updated = await prisma.scoreboard.update({ where: { id: b.id }, data: { ...body, ...(body.publicChannelId !== undefined && body.publicChannelId !== b.publicChannelId ? { publicMessageId: null } : {}) } });
    if (updated.publicChannelId) await updatePublicBoard(bot.ctx, b.id).catch(() => {});
    await audit(g(req), 'scoreboard.update', { id: b.id });
    res.json(updated);
  });

  r.delete('/:id', edit, async (req, res) => {
    const b = await board(req);
    await prisma.scoreboard.delete({ where: { id: b.id } });
    await audit(g(req), 'scoreboard.delete', { id: b.id, name: b.name });
    res.json({ ok: true });
  });

  r.get('/:id/standings', view, async (req, res) => {
    const b = await board(req);
    const seasonId = typeof req.query.season === 'string' ? req.query.season : undefined;
    if (seasonId && !(await prisma.season.findFirst({ where: { id: seasonId, boardId: b.id } }))) notFound('Saison');
    const limit = z.coerce.number().int().min(1).max(100).default(100).parse(req.query.limit);
    res.json((await standings(b, seasonId, limit)).map((e, idx) => ({ ...e, place: idx + 1 })));
  });

  r.post('/:id/points', edit, async (req, res) => {
    const b = await board(req);
    const body = z.object({ userId: snowflake, mode: z.enum(['add', 'remove', 'set']), amount: z.number().int().min(-1_000_000).max(1_000_000), reason: z.string().max(200).default('') }).parse(req.body);
    const total = await adjustPoints(bot.ctx, b, body.userId, g(req).user.userId, body.mode, body.amount, body.reason);
    await audit(g(req), 'scoreboard.points', { id: b.id, ...body });
    res.json({ points: total });
  });

  r.post('/:id/highscore', edit, async (req, res) => {
    const b = await board(req);
    if (b.type !== 'HIGHSCORE') throw new HttpError(400, 'Kein Highscore-Board');
    const body = z.object({ userId: snowflake, value: z.number().finite() }).parse(req.body);
    res.json(await applyHighscore(bot.ctx, b, body.userId, body.value, g(req).user.userId));
  });

  r.post('/:id/matches', edit, async (req, res) => {
    const b = await board(req);
    const body = z.object({ teams: z.array(z.array(snowflake).min(1).max(50)).min(2).max(10), winningTeam: z.number().int().min(0).nullable(), scoreText: z.string().max(100).nullable().default(null), confirm: z.boolean().default(true) }).parse(req.body);
    if (body.winningTeam !== null && body.winningTeam >= body.teams.length) throw new HttpError(400, 'Ungültiges Sieger-Team');
    try {
      const m = await reportMatch(b, g(req).user.userId, body.teams, body.winningTeam, body.scoreText);
      const result = body.confirm ? await confirmMatch(bot.ctx, m.id, g(req).user.userId) : null;
      await audit(g(req), 'scoreboard.match', { id: b.id, matchId: m.id });
      res.status(201).json(result?.match ?? m);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  });

  r.get('/:id/matches', view, async (req, res) => {
    const b = await board(req);
    const status = z.enum(['PENDING', 'CONFIRMED', 'REJECTED']).optional().parse(req.query.status);
    res.json(await prisma.match.findMany({ where: { boardId: b.id, ...(status ? { status } : {}) }, include: { participants: true }, orderBy: { createdAt: 'desc' }, take: 100 }));
  });

  r.post('/:id/matches/:matchId/:decision', edit, async (req, res) => {
    const b = await board(req);
    const m = await prisma.match.findFirst({ where: { id: String(req.params.matchId), boardId: b.id } });
    if (!m) notFound('Match');
    if (req.params.decision === 'confirm') await confirmMatch(bot.ctx, m.id, g(req).user.userId);
    else if (req.params.decision === 'reject') await rejectMatch(m.id, g(req).user.userId);
    else throw new HttpError(400, 'Unbekannte Aktion');
    await audit(g(req), `scoreboard.match.${req.params.decision}`, { matchId: m.id });
    res.json({ ok: true });
  });

  r.get('/:id/submissions', view, async (req, res) => {
    const b = await board(req);
    res.json(await prisma.scoreSubmission.findMany({ where: { boardId: b.id, status: 'PENDING' }, orderBy: { createdAt: 'asc' } }));
  });
  r.post('/:id/submissions/:subId/:decision', edit, async (req, res) => {
    const b = await board(req);
    const s = await prisma.scoreSubmission.findFirst({ where: { id: String(req.params.subId), boardId: b.id, status: 'PENDING' } });
    if (!s) notFound('Einreichung');
    const ok = req.params.decision === 'confirm';
    await prisma.scoreSubmission.update({ where: { id: s.id }, data: { status: ok ? 'CONFIRMED' : 'REJECTED', reviewedBy: g(req).user.userId } });
    if (ok) await applyHighscore(bot.ctx, b, s.userId, s.value, g(req).user.userId);
    res.json({ ok: true });
  });

  r.post('/:id/seasons/end', edit, async (req, res) => {
    const b = await board(req);
    const { name } = z.object({ name: z.string().max(60).optional() }).parse(req.body ?? {});
    const result = await endSeason(bot.ctx, b, name);
    await audit(g(req), 'scoreboard.season.end', { id: b.id, ended: result.ended.number });
    res.json(result);
  });

  r.post('/:id/rewards', edit, async (req, res) => {
    const b = await board(req);
    const body = z.object({ fromPlace: z.number().int().min(1).max(100), toPlace: z.number().int().min(1).max(100), roleId: snowflake }).refine((x) => x.toPlace >= x.fromPlace, 'toPlace ≥ fromPlace').parse(req.body);
    assertRole(g(req), body.roleId);
    const row = await prisma.placementReward.create({ data: { boardId: b.id, ...body } });
    await syncPlacementRewards(bot.ctx, b).catch(() => {});
    res.status(201).json(row);
  });
  r.delete('/:id/rewards/:rewardId', edit, async (req, res) => {
    const b = await board(req);
    await prisma.placementReward.deleteMany({ where: { id: String(req.params.rewardId), boardId: b.id } });
    res.json({ ok: true });
  });

  r.get('/:id/logs', view, async (req, res) => {
    const b = await board(req);
    res.json(await prisma.scoreLog.findMany({ where: { boardId: b.id }, orderBy: { createdAt: 'desc' }, take: 100 }));
  });

  // Turniere
  r.get('/tournaments/all', view, async (req, res) => {
    res.json(await prisma.tournament.findMany({ where: { guildId: g(req).guild.id }, include: { players: true, matches: true }, orderBy: { createdAt: 'desc' }, take: 50 }));
  });
  return r;
}
