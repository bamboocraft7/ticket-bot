import { Router } from 'express';
import { z } from 'zod';
import type { Bot } from '../../bot.js';
import type { AppConfig } from '../../config.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { audit, requireGuild } from '../access.js';
import { CUSTOM_COMMAND_NAME, invalidateAutomationCache } from '../../modules/automation/index.js';
import { workflowSchema } from '../../modules/automation/engine.js';
import { isSafeRegex } from '../../modules/moderation/automod.js';
import { HttpError, assertChannel, assertRole, g, notFound, snowflake } from './util.js';

const commandBody = z.object({
  name: z.string().regex(CUSTOM_COMMAND_NAME, 'Nur a-z, 0-9, _ und -'),
  description: z.string().min(1).max(100),
  response: z.string().min(1).max(2000),
  embed: z.boolean().default(false),
  ephemeral: z.boolean().default(false),
  requiredRoleId: snowflake.nullable().default(null),
  addRoleId: snowflake.nullable().default(null),
});

const triggerBody = z.object({
  pattern: z.string().min(1).max(200),
  matchType: z.enum(['EXACT', 'CONTAINS', 'STARTS_WITH', 'ENDS_WITH', 'REGEX']).default('CONTAINS'),
  caseSensitive: z.boolean().default(false),
  response: z.string().max(2000).nullable().default(null),
  reactEmoji: z.string().max(64).nullable().default(null),
  addRoleId: snowflake.nullable().default(null),
  deleteMessage: z.boolean().default(false),
  cooldownSeconds: z.number().int().min(0).max(86400).default(10),
  channelIds: z.array(snowflake).max(50).default([]),
  enabled: z.boolean().default(true),
}).refine((t) => t.matchType !== 'REGEX' || isSafeRegex(t.pattern), { message: 'Regex ungültig oder potenziell gefährlich', path: ['pattern'] })
  .refine((t) => t.response || t.reactEmoji || t.addRoleId || t.deleteMessage, { message: 'Mindestens eine Aktion nötig' });

const scheduleBody = z.object({
  channelId: snowflake,
  content: z.string().min(1).max(2000),
  embed: z.boolean().default(false),
  intervalMinutes: z.number().int().min(0).max(525600).refine((n) => n === 0 || n >= 5, 'Mindestens 5 Minuten'),
  nextRunAt: z.coerce.date(),
  enabled: z.boolean().default(true),
});

export function automationRouter(bot: Bot, cfg: AppConfig) {
  const r = Router({ mergeParams: true });
  const view = requireGuild(bot, cfg, 'VIEWER');
  const edit = requireGuild(bot, cfg, 'EDITOR');
  const gid = (req: any) => g(req).guild.id;

  // Eigene Befehle
  r.get('/commands', view, async (req, res) => res.json(await prisma.customCommand.findMany({ where: { guildId: gid(req) }, orderBy: { name: 'asc' } })));
  r.post('/commands', edit, async (req, res) => {
    const body = commandBody.parse(req.body);
    if (bot.ctx.builtinCommandNames().includes(body.name)) throw new HttpError(400, 'Name ist für einen eingebauten Befehl reserviert');
    assertRole(g(req), body.requiredRoleId);
    assertRole(g(req), body.addRoleId);
    if ((await prisma.customCommand.count({ where: { guildId: gid(req) } })) >= 50) throw new HttpError(400, 'Maximal 50 eigene Befehle');
    await ensureGuild(gid(req));
    const row = await prisma.customCommand.upsert({ where: { guildId_name: { guildId: gid(req), name: body.name } }, create: { guildId: gid(req), ...body }, update: body });
    await bot.ctx.syncGuildCommands(gid(req));
    await audit(g(req), 'command.save', { name: body.name });
    res.json(row);
  });
  r.delete('/commands/:id', edit, async (req, res) => {
    const del = await prisma.customCommand.deleteMany({ where: { id: String(req.params.id), guildId: gid(req) } });
    if (!del.count) notFound('Befehl');
    await bot.ctx.syncGuildCommands(gid(req));
    await audit(g(req), 'command.delete', { id: req.params.id });
    res.json({ ok: true });
  });

  // Trigger
  r.get('/triggers', view, async (req, res) => res.json(await prisma.trigger.findMany({ where: { guildId: gid(req) } })));
  const saveTrigger = async (req: any, id?: string) => {
    const body = triggerBody.parse(req.body);
    assertRole(g(req), body.addRoleId);
    body.channelIds.forEach((c) => assertChannel(g(req), c));
    await ensureGuild(gid(req));
    if (id) {
      const ex = await prisma.trigger.findFirst({ where: { id, guildId: gid(req) } });
      if (!ex) notFound('Trigger');
      return prisma.trigger.update({ where: { id }, data: body });
    }
    return prisma.trigger.create({ data: { guildId: gid(req), ...body } });
  };
  r.post('/triggers', edit, async (req, res) => { const t = await saveTrigger(req); invalidateAutomationCache(gid(req)); await audit(g(req), 'trigger.create', { id: t.id }); res.status(201).json(t); });
  r.put('/triggers/:id', edit, async (req, res) => { const t = await saveTrigger(req, String(req.params.id)); invalidateAutomationCache(gid(req)); res.json(t); });
  r.delete('/triggers/:id', edit, async (req, res) => {
    await prisma.trigger.deleteMany({ where: { id: String(req.params.id), guildId: gid(req) } });
    invalidateAutomationCache(gid(req));
    res.json({ ok: true });
  });

  // Geplante Nachrichten
  r.get('/scheduled', view, async (req, res) => res.json(await prisma.scheduledMessage.findMany({ where: { guildId: gid(req) }, orderBy: { nextRunAt: 'asc' } })));
  r.post('/scheduled', edit, async (req, res) => {
    const body = scheduleBody.parse(req.body);
    assertChannel(g(req), body.channelId);
    await ensureGuild(gid(req));
    const row = await prisma.scheduledMessage.create({ data: { guildId: gid(req), ...body } });
    await audit(g(req), 'scheduled.create', { id: row.id });
    res.status(201).json(row);
  });
  r.put('/scheduled/:id', edit, async (req, res) => {
    const body = scheduleBody.parse(req.body);
    assertChannel(g(req), body.channelId);
    const ex = await prisma.scheduledMessage.findFirst({ where: { id: String(req.params.id), guildId: gid(req) } });
    if (!ex) notFound('Geplante Nachricht');
    res.json(await prisma.scheduledMessage.update({ where: { id: ex.id }, data: body }));
  });
  r.delete('/scheduled/:id', edit, async (req, res) => {
    await prisma.scheduledMessage.deleteMany({ where: { id: String(req.params.id), guildId: gid(req) } });
    res.json({ ok: true });
  });

  // Workflows
  r.get('/workflows', view, async (req, res) => res.json(await prisma.workflow.findMany({ where: { guildId: gid(req) }, orderBy: { createdAt: 'asc' } })));
  const validateWorkflow = (req: any, wf: z.infer<typeof workflowSchema>) => {
    for (const c of wf.conditions) {
      if ('roleId' in c) assertRole(g(req), c.roleId);
      if ('channelIds' in c) c.channelIds.forEach((x) => assertChannel(g(req), x));
    }
    for (const a of wf.actions) {
      if ('roleId' in a) assertRole(g(req), a.roleId);
      if ('channelId' in a) assertChannel(g(req), a.channelId);
    }
  };
  r.post('/workflows', edit, async (req, res) => {
    const wf = workflowSchema.parse(req.body);
    validateWorkflow(req, wf);
    if ((await prisma.workflow.count({ where: { guildId: gid(req) } })) >= 50) throw new HttpError(400, 'Maximal 50 Workflows');
    await ensureGuild(gid(req));
    const row = await prisma.workflow.create({ data: { guildId: gid(req), ...wf } });
    invalidateAutomationCache(gid(req));
    await audit(g(req), 'workflow.create', { id: row.id, name: row.name });
    res.status(201).json(row);
  });
  r.put('/workflows/:id', edit, async (req, res) => {
    const wf = workflowSchema.parse(req.body);
    validateWorkflow(req, wf);
    const ex = await prisma.workflow.findFirst({ where: { id: String(req.params.id), guildId: gid(req) } });
    if (!ex) notFound('Workflow');
    const row = await prisma.workflow.update({ where: { id: ex.id }, data: wf });
    invalidateAutomationCache(gid(req));
    res.json(row);
  });
  r.delete('/workflows/:id', edit, async (req, res) => {
    await prisma.workflow.deleteMany({ where: { id: String(req.params.id), guildId: gid(req) } });
    invalidateAutomationCache(gid(req));
    res.json({ ok: true });
  });
  return r;
}
