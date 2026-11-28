import { Router } from 'express';
import { z } from 'zod';
import type { Bot } from '../../bot.js';
import type { AppConfig } from '../../config.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { audit, requireGuild } from '../access.js';
import { adjustXp, handleLevelChange, leaderboard, type LevelingConfig } from '../../modules/leveling/service.js';
import { progress } from '../../modules/leveling/xp.js';
import { assertRole, g, page, snowflake } from './util.js';

export function levelingRouter(bot: Bot, cfg: AppConfig) {
  const r = Router({ mergeParams: true });
  const view = requireGuild(bot, cfg, 'VIEWER');
  const edit = requireGuild(bot, cfg, 'EDITOR');

  r.get('/leaderboard', view, async (req, res) => {
    const p = page.parse(req.query);
    const { rows, total } = await leaderboard(g(req).guild.id, p.limit, p.page * p.limit);
    res.json({ total, rows: rows.map((row, idx) => ({ ...row, rank: p.page * p.limit + idx + 1, progress: progress(row.xp) })) });
  });

  r.post('/xp', edit, async (req, res) => {
    const body = z.object({ userId: snowflake, mode: z.enum(['add', 'remove', 'set']), amount: z.number().int().min(0).max(10_000_000) }).parse(req.body);
    const result = await adjustXp(g(req).guild.id, body.userId, body.mode, body.amount);
    const member = await g(req).guild.members.fetch(body.userId).catch(() => null);
    if (member && result.change) {
      const c = await bot.ctx.settings.config<LevelingConfig>(g(req).guild.id, 'leveling');
      await handleLevelChange(bot.ctx, member, result.change, { ...c, levelUpTarget: 'none' }, null);
    }
    await audit(g(req), 'xp.adjust', body);
    res.json(result);
  });

  r.delete('/members/:userId', edit, async (req, res) => {
    await prisma.memberLevel.deleteMany({ where: { guildId: g(req).guild.id, userId: snowflake.parse(req.params.userId) } });
    await audit(g(req), 'xp.reset', { userId: req.params.userId });
    res.json({ ok: true });
  });

  r.get('/rewards', view, async (req, res) => {
    res.json(await prisma.levelReward.findMany({ where: { guildId: g(req).guild.id }, orderBy: { level: 'asc' } }));
  });
  r.post('/rewards', edit, async (req, res) => {
    const body = z.object({ level: z.number().int().min(1).max(1000), roleId: snowflake, removeOnHigher: z.boolean().default(false) }).parse(req.body);
    assertRole(g(req), body.roleId);
    await ensureGuild(g(req).guild.id);
    const row = await prisma.levelReward.upsert({
      where: { guildId_level_roleId: { guildId: g(req).guild.id, level: body.level, roleId: body.roleId } },
      create: { guildId: g(req).guild.id, ...body }, update: { removeOnHigher: body.removeOnHigher },
    });
    await audit(g(req), 'reward.create', body);
    res.status(201).json(row);
  });
  r.delete('/rewards/:id', edit, async (req, res) => {
    await prisma.levelReward.deleteMany({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    await audit(g(req), 'reward.delete', { id: req.params.id });
    res.json({ ok: true });
  });

  /** XP-Verteilung nach Level (Diagramm) */
  r.get('/distribution', view, async (req, res) => {
    const rows = await prisma.memberLevel.groupBy({ by: ['level'], where: { guildId: g(req).guild.id }, _count: { _all: true }, orderBy: { level: 'asc' } });
    res.json(rows.map((x) => ({ level: x.level, count: x._count._all })));
  });
  return r;
}
