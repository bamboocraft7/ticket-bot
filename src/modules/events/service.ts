import type { Event, Prisma, Recurrence } from '@prisma/client';
import type { GuildTextBasedChannel } from 'discord.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import type { BotContext } from '../../core/types.js';
import { buildEventButtons, buildEventEmbed } from './render.js';
import { dueReminders, nextOccurrence, resolveRsvp, type Rsvp } from './logic.js';

export interface EventsConfig {
  defaultChannelId: string | null;
  announceChannelId: string | null;
  managerRoleId: string | null;
  dmReminders: boolean;
  defaultReminders: number[];
}

const include = { participants: true } as const;
const refreshTimers = new Map<string, NodeJS.Timeout>();

export async function getTextChannel(ctx: BotContext, channelId: string): Promise<GuildTextBasedChannel | null> {
  const ch = await ctx.client.channels.fetch(channelId).catch(() => null);
  if (!ch || ch.isDMBased() || !ch.isTextBased()) return null;
  return ch as GuildTextBasedChannel;
}

/** Postet das Event-Embed (oder aktualisiert es, falls schon vorhanden). */
export async function renderEventMessage(ctx: BotContext, eventId: string) {
  const ev = await prisma.event.findUnique({ where: { id: eventId }, include });
  if (!ev) return;
  const channel = await getTextChannel(ctx, ev.channelId);
  if (!channel) return;
  const payload = { embeds: [buildEventEmbed(ev)], components: buildEventButtons(ev) };
  if (ev.messageId) {
    const msg = await channel.messages.fetch(ev.messageId).catch(() => null);
    if (msg) { await msg.edit(payload); return; }
  }
  const content = ev.mentionRoleId ? `<@&${ev.mentionRoleId}>` : undefined;
  const msg = await channel.send({ ...payload, content, allowedMentions: { roles: ev.mentionRoleId ? [ev.mentionRoleId] : [] } });
  await prisma.event.update({ where: { id: ev.id }, data: { messageId: msg.id } });
}

/** Entprellt Nachrichten-Updates (schützt vor Rate-Limits bei vielen gleichzeitigen Zusagen). */
export function scheduleRefresh(ctx: BotContext, eventId: string, guildId: string) {
  clearTimeout(refreshTimers.get(eventId));
  refreshTimers.set(eventId, setTimeout(() => {
    refreshTimers.delete(eventId);
    renderEventMessage(ctx, eventId).catch((err) => ctx.logger.warn({ err, eventId }, 'Event-Nachricht konnte nicht aktualisiert werden'));
    ctx.bus.publish(guildId, 'events:updated', { eventId });
  }, 1500));
}

export interface CreateEventInput {
  guildId: string;
  channelId: string;
  creatorId: string;
  title: string;
  description?: string;
  startsAt: Date;
  durationMinutes?: number;
  timezone: string;
  maxParticipants?: number | null;
  recurrence?: Recurrence;
  recurrenceEnd?: Date | null;
  remindMinutes?: number[];
  mentionRoleId?: string | null;
  imageUrl?: string | null;
  color?: number;
}

export async function createEvent(ctx: BotContext, input: CreateEventInput) {
  await ensureGuild(input.guildId);
  const ev = await prisma.event.create({
    data: {
      guildId: input.guildId,
      channelId: input.channelId,
      creatorId: input.creatorId,
      title: input.title,
      description: input.description ?? '',
      startsAt: input.startsAt,
      durationMinutes: input.durationMinutes ?? 60,
      timezone: input.timezone,
      maxParticipants: input.maxParticipants ?? null,
      recurrence: input.recurrence ?? 'NONE',
      recurrenceEnd: input.recurrenceEnd ?? null,
      remindMinutes: input.remindMinutes ?? [60, 15],
      mentionRoleId: input.mentionRoleId ?? null,
      imageUrl: input.imageUrl ?? null,
      color: input.color ?? 0x5865f2,
    },
  });
  if (ev.recurrence !== 'NONE') await prisma.event.update({ where: { id: ev.id }, data: { seriesId: ev.id } });
  await renderEventMessage(ctx, ev.id);
  await announce(ctx, ev);
  ctx.bus.publish(ev.guildId, 'events:created', { eventId: ev.id });
  return ev;
}

async function announce(ctx: BotContext, ev: Event) {
  const cfg = await ctx.settings.config<EventsConfig>(ev.guildId, 'events');
  if (!cfg.announceChannelId || cfg.announceChannelId === ev.channelId) return;
  const ch = await getTextChannel(ctx, cfg.announceChannelId);
  const fresh = await prisma.event.findUnique({ where: { id: ev.id } });
  if (!ch || !fresh?.messageId) return;
  await ch.send({
    content: `📢 Neues Event: **${ev.title}** – <t:${Math.floor(ev.startsAt.getTime() / 1000)}:F>\nhttps://discord.com/channels/${ev.guildId}/${ev.channelId}/${fresh.messageId}`,
    allowedMentions: { parse: [] },
  });
}

export async function updateEvent(ctx: BotContext, guildId: string, id: string, data: Prisma.EventUpdateInput) {
  const ev = await prisma.event.findFirst({ where: { id, guildId } });
  if (!ev) return null;
  // Bei geänderter Startzeit Erinnerungen zurücksetzen
  if (data.startsAt) data.remindersSent = [];
  const updated = await prisma.event.update({ where: { id }, data });
  if (updated.maxParticipants !== ev.maxParticipants) await promoteWaitlist(id);
  scheduleRefresh(ctx, id, guildId);
  return updated;
}

export async function deleteEvent(ctx: BotContext, guildId: string, id: string) {
  const ev = await prisma.event.findFirst({ where: { id, guildId } });
  if (!ev) return false;
  if (ev.messageId) {
    const ch = await getTextChannel(ctx, ev.channelId);
    await ch?.messages.delete(ev.messageId).catch(() => {});
  }
  await prisma.event.delete({ where: { id } });
  ctx.bus.publish(guildId, 'events:deleted', { eventId: id });
  return true;
}

/** Rückt Wartelisten-Teilnehmer nach, solange Plätze frei sind. Gibt nachgerückte User-IDs zurück. */
export async function promoteWaitlist(eventId: string): Promise<string[]> {
  return prisma.$transaction(async (tx) => {
    const ev = await tx.event.findUnique({ where: { id: eventId }, include });
    if (!ev) return [];
    const going = ev.participants.filter((p) => p.status === 'GOING').length;
    const free = ev.maxParticipants ? ev.maxParticipants - going : Infinity;
    if (free <= 0) return [];
    const waiting = ev.participants.filter((p) => p.status === 'WAITLIST').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const promote = waiting.slice(0, free === Infinity ? waiting.length : free);
    for (const p of promote) {
      await tx.eventParticipant.update({ where: { eventId_userId: { eventId, userId: p.userId } }, data: { status: 'GOING' } });
    }
    return promote.map((p) => p.userId);
  });
}

/** Setzt den RSVP-Status eines Benutzers (transaktional, damit maxParticipants nie überschritten wird). */
export async function setRsvp(eventId: string, userId: string, requested: Rsvp) {
  const result = await prisma.$transaction(async (tx) => {
    const ev = await tx.event.findUnique({ where: { id: eventId }, include });
    if (!ev) throw new Error('Event nicht gefunden');
    if (ev.closed || ev.cancelled) return { status: null as Rsvp | null, ev };
    const current = ev.participants.find((p) => p.userId === userId);
    const goingCount = ev.participants.filter((p) => p.status === 'GOING').length;
    const status = resolveRsvp(requested, goingCount, ev.maxParticipants, current?.status === 'GOING');
    if (current?.status === status) {
      // erneutes Klicken entfernt die Antwort
      await tx.eventParticipant.delete({ where: { eventId_userId: { eventId, userId } } });
      return { status: null, ev, removed: true };
    }
    await tx.eventParticipant.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId, status },
      update: { status },
    });
    return { status, ev };
  }, { isolationLevel: 'Serializable' });
  const promoted = await promoteWaitlist(eventId);
  return { ...result, promoted };
}

export async function upcomingEvents(guildId: string, limit = 25) {
  return prisma.event.findMany({
    where: { guildId, cancelled: false, startsAt: { gte: new Date(Date.now() - 6 * 3600_000) }, closed: false },
    orderBy: { startsAt: 'asc' },
    take: limit,
    include: { _count: { select: { participants: { where: { status: 'GOING' } } } } },
  });
}

// ───────────── Geplante Aufgaben ─────────────

export async function processReminders(ctx: BotContext) {
  const now = new Date();
  const soon = new Date(now.getTime() + 7 * 86400_000);
  const events = await prisma.event.findMany({
    where: { cancelled: false, closed: false, startsAt: { gt: now, lte: soon } },
    include,
  });
  for (const ev of events) {
    const due = dueReminders(ev.startsAt, ev.remindMinutes, ev.remindersSent, now);
    if (due.length === 0) continue;
    if (!(await ctx.settings.isEnabled(ev.guildId, 'events'))) continue;
    // Markieren vor dem Senden → keine doppelten Erinnerungen bei Fehlern/Neustart
    await prisma.event.update({ where: { id: ev.id }, data: { remindersSent: [...ev.remindersSent, ...due] } });
    const cfg = await ctx.settings.config<EventsConfig>(ev.guildId, 'events');
    const going = ev.participants.filter((p) => p.status === 'GOING').map((p) => p.userId);
    const ch = await getTextChannel(ctx, ev.channelId);
    const link = ev.messageId ? `https://discord.com/channels/${ev.guildId}/${ev.channelId}/${ev.messageId}` : '';
    const text = `⏰ **${ev.title}** beginnt <t:${Math.floor(ev.startsAt.getTime() / 1000)}:R>! ${link}`;
    if (ch) {
      // Mentions in Blöcken, damit Nachrichten unter 2000 Zeichen bleiben
      const mentions = going.map((id) => `<@${id}>`);
      const chunk = mentions.slice(0, 60).join(' ');
      await ch.send({ content: `${text}\n${chunk}`.slice(0, 2000), allowedMentions: { users: going.slice(0, 60) } }).catch(() => {});
    }
    if (cfg.dmReminders) {
      for (const uid of going.slice(0, 100)) {
        const user = await ctx.client.users.fetch(uid).catch(() => null);
        await user?.send(text).catch(() => {}); // DMs evtl. deaktiviert
      }
    }
  }
}

export async function processLifecycle(ctx: BotContext) {
  const now = new Date();
  // 1) Wiederkehrende Events: nächste Instanz anlegen, sobald die aktuelle begonnen hat
  const started = await prisma.event.findMany({
    where: { recurrence: { not: 'NONE' }, nextSpawned: false, cancelled: false, startsAt: { lte: now } },
    take: 50,
  });
  for (const ev of started) {
    const next = nextOccurrence(ev.startsAt, ev.recurrence, ev.timezone);
    await prisma.event.update({ where: { id: ev.id }, data: { nextSpawned: true } });
    if (!next || (ev.recurrenceEnd && next > ev.recurrenceEnd)) continue;
    if (!(await ctx.settings.isEnabled(ev.guildId, 'events'))) continue;
    const created = await prisma.event.create({
      data: {
        guildId: ev.guildId, channelId: ev.channelId, creatorId: ev.creatorId, title: ev.title,
        description: ev.description, startsAt: next, durationMinutes: ev.durationMinutes, timezone: ev.timezone,
        maxParticipants: ev.maxParticipants, recurrence: ev.recurrence, recurrenceEnd: ev.recurrenceEnd,
        remindMinutes: ev.remindMinutes, mentionRoleId: ev.mentionRoleId, imageUrl: ev.imageUrl, color: ev.color,
        seriesId: ev.seriesId ?? ev.id,
      },
    });
    await renderEventMessage(ctx, created.id).catch((err) => ctx.logger.warn({ err }, 'Folge-Event konnte nicht gepostet werden'));
    ctx.bus.publish(ev.guildId, 'events:created', { eventId: created.id });
  }
  // 2) Abgelaufene Events schließen (Buttons deaktivieren)
  const ended = await prisma.event.findMany({ where: { closed: false, startsAt: { lte: now } }, take: 100 });
  for (const ev of ended) {
    if (ev.startsAt.getTime() + ev.durationMinutes * 60_000 > now.getTime()) continue;
    await prisma.event.update({ where: { id: ev.id }, data: { closed: true } });
    scheduleRefresh(ctx, ev.id, ev.guildId);
  }
}
