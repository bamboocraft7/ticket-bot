import { Router } from 'express';
import type { Bot } from '../../bot.js';
import { prisma } from '../../lib/prisma.js';
import { standings } from '../../modules/scoreboards/service.js';
import { progress } from '../../modules/leveling/xp.js';
import { HttpError, snowflake } from './util.js';

/**
 * Öffentliche, nur lesende Leaderboards (ohne Login) – z. B. zum Einbetten auf einer Community-Website.
 * Es werden ausschließlich Anzeigenamen, Avatare und Ranglistenwerte ausgegeben.
 */
export function publicRouter(bot: Bot) {
  const r = Router();

  async function users(guildId: string, ids: string[]) {
    const guild = bot.client.guilds.cache.get(guildId);
    const out: Record<string, { name: string; avatar: string }> = {};
    for (const id of ids) {
      const m = guild?.members.cache.get(id);
      const u = m?.user ?? bot.client.users.cache.get(id) ?? (await bot.client.users.fetch(id).catch(() => null));
      out[id] = { name: m?.displayName ?? u?.globalName ?? u?.username ?? 'Unbekannt', avatar: u?.displayAvatarURL({ size: 64 }) ?? '' };
    }
    return out;
  }

  r.get('/:guildId', async (req, res) => {
    const guildId = snowflake.parse(req.params.guildId);
    const guild = bot.client.guilds.cache.get(guildId);
    if (!guild) throw new HttpError(404, 'Server nicht gefunden');
    const boards = await prisma.scoreboard.findMany({ where: { guildId }, select: { id: true, name: true, game: true, type: true, description: true } });
    const levelingOn = await bot.ctx.settings.isEnabled(guildId, 'leveling');
    const boardsOn = await bot.ctx.settings.isEnabled(guildId, 'scoreboards');
    res.json({ name: guild.name, icon: guild.iconURL({ size: 128 }), leveling: levelingOn, boards: boardsOn ? boards : [] });
  });

  r.get('/:guildId/levels', async (req, res) => {
    const guildId = snowflake.parse(req.params.guildId);
    if (!bot.client.guilds.cache.has(guildId) || !(await bot.ctx.settings.isEnabled(guildId, 'leveling'))) throw new HttpError(404, 'Nicht verfügbar');
    const rows = await prisma.memberLevel.findMany({ where: { guildId }, orderBy: { xp: 'desc' }, take: 100 });
    const names = await users(guildId, rows.slice(0, 100).map((x) => x.userId));
    res.json(rows.map((x, idx) => ({ rank: idx + 1, ...names[x.userId], level: x.level, xp: x.xp, messages: x.messages, progress: progress(x.xp).ratio })));
  });

  r.get('/:guildId/boards/:boardId', async (req, res) => {
    const guildId = snowflake.parse(req.params.guildId);
    if (!(await bot.ctx.settings.isEnabled(guildId, 'scoreboards'))) throw new HttpError(404, 'Nicht verfügbar');
    const board = await prisma.scoreboard.findFirst({ where: { id: String(req.params.boardId), guildId } });
    if (!board) throw new HttpError(404, 'Scoreboard nicht gefunden');
    const rows = await standings(board, undefined, 100);
    const names = await users(guildId, rows.map((x) => x.userId));
    res.json({
      board: { name: board.name, game: board.game, type: board.type, description: board.description },
      rows: rows.map((x, idx) => ({ place: idx + 1, ...names[x.userId], points: x.points, rating: x.rating, highscore: x.highscore, wins: x.wins, losses: x.losses, draws: x.draws })),
    });
  });
  return r;
}
