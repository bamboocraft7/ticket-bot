import { Router } from 'express';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { z } from 'zod';
import type { Bot } from '../../bot.js';
import type { AppConfig } from '../../config.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { isValidTimezone } from '../../lib/time.js';
import { audit, invalidateAccess, requireGuild } from '../access.js';
import type { ModuleName } from '../../core/types.js';
import { HttpError, g, snowflake } from './util.js';

export function guildRouter(bot: Bot, cfg: AppConfig) {
  const r = Router({ mergeParams: true });
  const view = requireGuild(bot, cfg, 'VIEWER');
  const edit = requireGuild(bot, cfg, 'EDITOR');
  const admin = requireGuild(bot, cfg, 'ADMIN');

  /** Server-Übersicht inkl. Kanälen, Rollen und Modulstatus */
  r.get('/', view, async (req, res) => {
    const guild = g(req).guild;
    await ensureGuild(guild.id, guild.name);
    const row = await prisma.guild.findUnique({ where: { id: guild.id } });
    const me = guild.members.me;
    const modules = [];
    for (const m of bot.ctx.settings.listModules()) {
      const s = await bot.ctx.settings.get(guild.id, m.name);
      modules.push({ name: m.name, displayName: m.displayName, description: m.description, toggleable: m.toggleable, enabled: s.enabled, commands: (m.commands ?? []).map((c) => c.data.name) });
    }
    res.json({
      id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }), memberCount: guild.memberCount,
      timezone: row?.timezone ?? 'Europe/Berlin', access: g(req).access,
      channels: guild.channels.cache
        .filter((c) => [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildCategory, ChannelType.GuildForum].includes(c.type))
        .map((c) => ({ id: c.id, name: c.name, type: c.type, parentId: c.parentId, position: 'rawPosition' in c ? c.rawPosition : 0,
          canSend: me ? c.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) ?? false : false }))
        .sort((a, b) => a.position - b.position),
      roles: guild.roles.cache.filter((x) => x.id !== guild.id).map((x) => ({
        id: x.id, name: x.name, color: x.hexColor, position: x.position, managed: x.managed,
        assignable: !!me && !x.managed && x.position < me.roles.highest.position && me.permissions.has(PermissionFlagsBits.ManageRoles),
      })).sort((a, b) => b.position - a.position),
      modules,
    });
  });

  r.patch('/', admin, async (req, res) => {
    const body = z.object({ timezone: z.string().refine(isValidTimezone, 'Ungültige Zeitzone') }).parse(req.body);
    await prisma.guild.update({ where: { id: g(req).guild.id }, data: { timezone: body.timezone } });
    bot.ctx.settings.invalidateGuild(g(req).guild.id);
    await audit(g(req), 'guild.update', body);
    res.json({ ok: true });
  });

  /** Kennzahlen für die Übersichtsseite */
  r.get('/stats', view, async (req, res) => {
    const guildId = g(req).guild.id;
    const since = new Date(Date.now() - 30 * 86400_000);
    const [members, xpAgg, cases, upcoming, boards, matches] = await Promise.all([
      prisma.memberLevel.count({ where: { guildId } }),
      prisma.memberLevel.aggregate({ where: { guildId }, _sum: { messages: true, xp: true } }),
      prisma.modCase.count({ where: { guildId, createdAt: { gte: since } } }),
      prisma.event.count({ where: { guildId, cancelled: false, closed: false, startsAt: { gte: new Date() } } }),
      prisma.scoreboard.count({ where: { guildId } }),
      prisma.match.count({ where: { board: { guildId }, status: 'CONFIRMED', createdAt: { gte: since } } }),
    ]);
    const recentCases = await prisma.modCase.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' }, take: 6 });
    res.json({ activeMembers: members, totalMessages: xpAgg._sum.messages ?? 0, totalXp: xpAgg._sum.xp ?? 0, casesLast30d: cases, upcomingEvents: upcoming, scoreboards: boards, matchesLast30d: matches, recentCases, memberCount: g(req).guild.memberCount });
  });

  r.put('/modules/:module', edit, async (req, res) => {
    const name = String(req.params.module) as ModuleName;
    const def = bot.ctx.settings.getModuleDef(name);
    if (!def) throw new HttpError(404, 'Unbekanntes Modul');
    if (!def.toggleable) throw new HttpError(400, 'Dieses Modul kann nicht deaktiviert werden');
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    await bot.ctx.settings.setEnabled(g(req).guild.id, name, enabled);
    await audit(g(req), 'module.toggle', { module: name, enabled });
    bot.ctx.bus.publish(g(req).guild.id, 'module:toggled', { module: name, enabled });
    res.json({ ok: true });
  });

  r.get('/modules/:module/config', view, async (req, res) => {
    const name = String(req.params.module) as ModuleName;
    if (!bot.ctx.settings.getModuleDef(name)) throw new HttpError(404, 'Unbekanntes Modul');
    res.json(await bot.ctx.settings.get(g(req).guild.id, name));
  });

  r.patch('/modules/:module/config', edit, async (req, res) => {
    const name = String(req.params.module) as ModuleName;
    if (!bot.ctx.settings.getModuleDef(name)) throw new HttpError(404, 'Unbekanntes Modul');
    const patch = z.record(z.unknown()).parse(req.body);
    // Kanal-/Rollen-IDs in der Konfiguration müssen zum Server gehören
    const guild = g(req).guild;
    const check = (key: string, value: unknown): void => {
      if (Array.isArray(value)) return value.forEach((v) => check(key, v));
      if (value && typeof value === 'object') return Object.entries(value).forEach(([k, v]) => check(k, v));
      if (typeof value !== 'string' || !/^\d{17,20}$/.test(value)) return;
      if (/channel/i.test(key) && !guild.channels.cache.has(value)) throw new HttpError(400, `Kanal ${value} gehört nicht zu diesem Server`);
      if (/role/i.test(key) && !guild.roles.cache.has(value)) throw new HttpError(400, `Rolle ${value} gehört nicht zu diesem Server`);
    };
    check('', patch);
    const config = await bot.ctx.settings.updateConfig(guild.id, name, patch);
    await audit(g(req), 'module.config', { module: name, keys: Object.keys(patch) });
    res.json({ config });
  });

  // ───── Berechtigungsverwaltung ─────
  r.get('/access', admin, async (req, res) => {
    res.json(await prisma.dashboardAccess.findMany({ where: { guildId: g(req).guild.id }, orderBy: { createdAt: 'asc' } }));
  });
  r.post('/access', admin, async (req, res) => {
    const body = z.object({ targetId: snowflake, isRole: z.boolean(), level: z.enum(['VIEWER', 'EDITOR', 'ADMIN']) }).parse(req.body);
    if (body.isRole && !g(req).guild.roles.cache.has(body.targetId)) throw new HttpError(400, 'Rolle nicht gefunden');
    const row = await prisma.dashboardAccess.upsert({
      where: { guildId_targetId: { guildId: g(req).guild.id, targetId: body.targetId } },
      create: { guildId: g(req).guild.id, ...body }, update: { level: body.level, isRole: body.isRole },
    });
    invalidateAccess(g(req).guild.id);
    await audit(g(req), 'access.grant', body);
    res.json(row);
  });
  r.delete('/access/:id', admin, async (req, res) => {
    await prisma.dashboardAccess.deleteMany({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    invalidateAccess(g(req).guild.id);
    await audit(g(req), 'access.revoke', { id: req.params.id });
    res.json({ ok: true });
  });

  r.get('/audit', admin, async (req, res) => {
    res.json(await prisma.dashboardAudit.findMany({ where: { guildId: g(req).guild.id }, orderBy: { createdAt: 'desc' }, take: 100 }));
  });

  /** Mitgliedersuche für Auswahlfelder */
  r.get('/members/search', view, async (req, res) => {
    const q = z.string().min(1).max(32).parse(req.query.q);
    const members = await g(req).guild.members.search({ query: q, limit: 10 }).catch(() => null);
    res.json((members ? [...members.values()] : []).map((m) => ({ id: m.id, name: m.displayName, username: m.user.username, avatar: m.displayAvatarURL({ size: 64 }) })));
  });

  /** Benutzer-IDs → Anzeigenamen (für Listen) */
  r.post('/users/resolve', view, async (req, res) => {
    const ids = z.array(snowflake).max(100).parse(req.body.ids);
    const out: Record<string, { name: string; avatar: string }> = {};
    for (const id of ids) {
      const m = g(req).guild.members.cache.get(id);
      const u = m?.user ?? bot.client.users.cache.get(id) ?? (await bot.client.users.fetch(id).catch(() => null));
      if (u) out[id] = { name: m?.displayName ?? u.globalName ?? u.username, avatar: u.displayAvatarURL({ size: 64 }) };
    }
    res.json(out);
  });
  return r;
}
