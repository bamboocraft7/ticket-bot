import { Router } from 'express';
import { z } from 'zod';
import type { Bot } from '../../bot.js';
import type { AppConfig } from '../../config.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { audit, requireGuild } from '../access.js';
import { moderationStats } from '../../modules/moderation/service.js';
import { AUTOMOD_TYPES, DEFAULT_RULES, invalidateAutomodCache } from '../../modules/moderation/index.js';
import { isSafeRegex } from '../../modules/moderation/automod.js';
import { HttpError, assertChannel, assertRole, g, notFound, page, snowflake } from './util.js';

const ruleBody = z.object({
  name: z.string().min(1).max(60),
  type: z.enum(AUTOMOD_TYPES as [string, ...string[]]),
  enabled: z.boolean().default(true),
  config: z.record(z.unknown()).default({}),
  actions: z.array(z.enum(['DELETE', 'WARN', 'TIMEOUT', 'KICK', 'BAN', 'LOG'])).min(1).max(6),
  timeoutSeconds: z.number().int().min(10).max(28 * 86400).default(300),
  exemptRoles: z.array(snowflake).max(50).default([]),
  exemptChannels: z.array(snowflake).max(50).default([]),
});

export function moderationRouter(bot: Bot, cfg: AppConfig) {
  const r = Router({ mergeParams: true });
  const view = requireGuild(bot, cfg, 'VIEWER');
  const edit = requireGuild(bot, cfg, 'EDITOR');

  r.get('/cases', view, async (req, res) => {
    const p = page.parse(req.query);
    const q = z.object({ userId: snowflake.optional(), type: z.string().optional(), automod: z.enum(['true', 'false']).optional() }).parse(req.query);
    const where = { guildId: g(req).guild.id, ...(q.userId ? { userId: q.userId } : {}), ...(q.type ? { type: q.type as any } : {}), ...(q.automod ? { automod: q.automod === 'true' } : {}) };
    const [rows, total] = await Promise.all([
      prisma.modCase.findMany({ where, orderBy: { caseNumber: 'desc' }, take: p.limit, skip: p.page * p.limit }),
      prisma.modCase.count({ where }),
    ]);
    res.json({ rows, total });
  });

  r.patch('/cases/:number', edit, async (req, res) => {
    const body = z.object({ reason: z.string().min(1).max(1000).optional(), active: z.boolean().optional() }).parse(req.body);
    const caseNumber = z.coerce.number().int().parse(req.params.number);
    const c = await prisma.modCase.findUnique({ where: { guildId_caseNumber: { guildId: g(req).guild.id, caseNumber } } });
    if (!c) notFound('Fall');
    const updated = await prisma.modCase.update({ where: { id: c.id }, data: body });
    await audit(g(req), 'case.update', { caseNumber, ...body });
    res.json(updated);
  });

  r.get('/stats', view, async (req, res) => {
    const days = z.coerce.number().int().min(1).max(365).default(30).parse(req.query.days);
    res.json(await moderationStats(g(req).guild.id, days));
  });

  r.get('/automod', view, async (req, res) => {
    res.json(await prisma.automodRule.findMany({ where: { guildId: g(req).guild.id }, orderBy: { createdAt: 'asc' } }));
  });

  const validateRule = (req: any, body: Partial<z.infer<typeof ruleBody>>) => {
    for (const id of body.exemptRoles ?? []) assertRole(g(req), id);
    for (const id of body.exemptChannels ?? []) assertChannel(g(req), id);
    if (body.type === 'CUSTOM_REGEX' && !isSafeRegex(String(body.config?.pattern ?? ''))) throw new HttpError(400, 'Regex ungültig oder potenziell gefährlich');
  };

  r.post('/automod', edit, async (req, res) => {
    const body = ruleBody.parse(req.body);
    validateRule(req, body);
    await ensureGuild(g(req).guild.id);
    const rule = await prisma.automodRule.create({ data: { ...body, guildId: g(req).guild.id, type: body.type as any, config: body.config as object } });
    invalidateAutomodCache(g(req).guild.id);
    await audit(g(req), 'automod.create', { id: rule.id, name: rule.name });
    res.status(201).json(rule);
  });

  r.post('/automod/defaults', edit, async (req, res) => {
    const guildId = g(req).guild.id;
    await ensureGuild(guildId);
    const have = new Set((await prisma.automodRule.findMany({ where: { guildId }, select: { type: true } })).map((x) => x.type));
    const create = DEFAULT_RULES.filter((x) => !have.has(x.type));
    for (const x of create) await prisma.automodRule.create({ data: { guildId, name: x.name, type: x.type, config: x.config, actions: x.actions, timeoutSeconds: x.timeoutSeconds ?? 300 } });
    invalidateAutomodCache(guildId);
    res.json({ created: create.length });
  });

  r.patch('/automod/:id', edit, async (req, res) => {
    const body = ruleBody.partial().parse(req.body);
    const existing = await prisma.automodRule.findFirst({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    if (!existing) notFound('Regel');
    validateRule(req, { ...body, type: body.type ?? existing.type, config: body.config ?? (existing.config as Record<string, unknown>) });
    const rule = await prisma.automodRule.update({ where: { id: existing.id }, data: { ...body, type: body.type as any, config: body.config as object | undefined } });
    invalidateAutomodCache(g(req).guild.id);
    await audit(g(req), 'automod.update', { id: rule.id });
    res.json(rule);
  });

  r.delete('/automod/:id', edit, async (req, res) => {
    await prisma.automodRule.deleteMany({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    invalidateAutomodCache(g(req).guild.id);
    await audit(g(req), 'automod.delete', { id: req.params.id });
    res.json({ ok: true });
  });
  return r;
}
