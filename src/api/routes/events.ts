import { Router } from 'express';
import { z } from 'zod';
import type { Bot } from '../../bot.js';
import type { AppConfig } from '../../config.js';
import { prisma } from '../../lib/prisma.js';
import { isValidTimezone } from '../../lib/time.js';
import { audit, requireGuild } from '../access.js';
import { createEvent, deleteEvent, setRsvp, scheduleRefresh, updateEvent } from '../../modules/events/service.js';
import { assertChannel, assertRole, g, notFound, snowflake } from './util.js';

const eventBody = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(3000).default(''),
  startsAt: z.coerce.date(),
  durationMinutes: z.number().int().min(5).max(10080).default(60),
  timezone: z.string().refine(isValidTimezone, 'Ungültige Zeitzone'),
  channelId: snowflake,
  maxParticipants: z.number().int().min(1).max(1000).nullable().default(null),
  recurrence: z.enum(['NONE', 'DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY']).default('NONE'),
  recurrenceEnd: z.coerce.date().nullable().default(null),
  remindMinutes: z.array(z.number().int().min(1).max(10080)).max(5).default([60, 15]),
  mentionRoleId: snowflake.nullable().default(null),
  imageUrl: z.string().url().startsWith('https://').nullable().default(null),
  color: z.number().int().min(0).max(0xffffff).default(0x5865f2),
});

export function eventsRouter(bot: Bot, cfg: AppConfig) {
  const r = Router({ mergeParams: true });
  const view = requireGuild(bot, cfg, 'VIEWER');
  const edit = requireGuild(bot, cfg, 'EDITOR');

  r.get('/', view, async (req, res) => {
    const scope = req.query.scope === 'past' ? 'past' : 'upcoming';
    const now = new Date();
    res.json(await prisma.event.findMany({
      where: { guildId: g(req).guild.id, ...(scope === 'past' ? { startsAt: { lt: now } } : { startsAt: { gte: new Date(now.getTime() - 6 * 3600_000) } }) },
      orderBy: { startsAt: scope === 'past' ? 'desc' : 'asc' }, take: 100, include: { participants: true },
    }));
  });

  r.post('/', edit, async (req, res) => {
    const body = eventBody.parse(req.body);
    assertChannel(g(req), body.channelId);
    assertRole(g(req), body.mentionRoleId);
    const ev = await createEvent(bot.ctx, { ...body, guildId: g(req).guild.id, creatorId: g(req).user.userId });
    await audit(g(req), 'event.create', { id: ev.id, title: ev.title });
    res.status(201).json(ev);
  });

  r.patch('/:id', edit, async (req, res) => {
    const body = eventBody.partial().extend({ cancelled: z.boolean().optional() }).parse(req.body);
    assertChannel(g(req), body.channelId);
    assertRole(g(req), body.mentionRoleId);
    const ev = await updateEvent(bot.ctx, g(req).guild.id, String(req.params.id), { ...body, ...(body.startsAt ? { closed: false } : {}) });
    if (!ev) notFound('Event');
    await audit(g(req), 'event.update', { id: ev.id });
    res.json(ev);
  });

  r.delete('/:id', edit, async (req, res) => {
    if (!(await deleteEvent(bot.ctx, g(req).guild.id, String(req.params.id)))) notFound('Event');
    await audit(g(req), 'event.delete', { id: req.params.id });
    res.json({ ok: true });
  });

  /** Teilnehmer manuell setzen/entfernen */
  r.put('/:id/participants/:userId', edit, async (req, res) => {
    const ev = await prisma.event.findFirst({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    if (!ev) notFound('Event');
    const { status } = z.object({ status: z.enum(['GOING', 'MAYBE', 'DECLINED']).nullable() }).parse(req.body);
    const userId = snowflake.parse(req.params.userId);
    if (status === null) await prisma.eventParticipant.deleteMany({ where: { eventId: ev.id, userId } });
    else await setRsvp(ev.id, userId, status);
    scheduleRefresh(bot.ctx, ev.id, ev.guildId);
    res.json({ ok: true });
  });
  return r;
}
