import type { NextFunction, Request, Response } from 'express';
import { PermissionFlagsBits, type Guild } from 'discord.js';
import type { AccessLevel } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { Bot } from '../bot.js';
import type { AppConfig } from '../config.js';
import type { AuthedRequest } from './auth.js';

export const LEVEL_RANK: Record<AccessLevel, number> = { VIEWER: 1, EDITOR: 2, ADMIN: 3 };

export interface GuildRequest extends AuthedRequest { guild: Guild; access: AccessLevel }

const cache = new Map<string, { at: number; level: AccessLevel | null }>();

/** Ermittelt die Dashboard-Berechtigung eines Benutzers für einen Server. */
export async function accessLevel(bot: Bot, cfg: AppConfig, guild: Guild, userId: string): Promise<AccessLevel | null> {
  const key = `${guild.id}:${userId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.level;
  let level: AccessLevel | null = null;
  if (cfg.ownerIds.includes(userId) || guild.ownerId === userId) level = 'ADMIN';
  else {
    const member = await guild.members.fetch(userId).catch(() => null);
    if (member) {
      if (member.permissions.has(PermissionFlagsBits.ManageGuild)) level = 'ADMIN';
      else {
        const grants = await prisma.dashboardAccess.findMany({ where: { guildId: guild.id } });
        for (const g of grants) {
          const applies = g.isRole ? member.roles.cache.has(g.targetId) : g.targetId === userId;
          if (applies && (!level || LEVEL_RANK[g.level] > LEVEL_RANK[level])) level = g.level;
        }
      }
    }
  }
  cache.set(key, { at: Date.now(), level });
  return level;
}

export function invalidateAccess(guildId: string) {
  for (const k of cache.keys()) if (k.startsWith(`${guildId}:`)) cache.delete(k);
}

/** Middleware: :guildId muss existieren, Bot muss Mitglied sein, Benutzer braucht mindestens `min`. */
export function requireGuild(bot: Bot, cfg: AppConfig, min: AccessLevel = 'VIEWER') {
  return async (req: Request, res: Response, next: NextFunction) => {
    const guildId = String(req.params.guildId ?? '');
    if (!/^\d{17,20}$/.test(guildId)) return res.status(400).json({ error: 'Ungültige Server-ID' });
    const guild = bot.client.guilds.cache.get(guildId);
    if (!guild) return res.status(404).json({ error: 'Der Bot ist nicht auf diesem Server' });
    const level = await accessLevel(bot, cfg, guild, (req as AuthedRequest).user.userId);
    if (!level) return res.status(403).json({ error: 'Kein Zugriff auf diesen Server' });
    // Lesen erlaubt VIEWER; schreibende Methoden erfordern mindestens EDITOR
    const needed = req.method === 'GET' ? min : (LEVEL_RANK[min] < LEVEL_RANK.EDITOR ? 'EDITOR' : min);
    if (LEVEL_RANK[level] < LEVEL_RANK[needed]) return res.status(403).json({ error: `Benötigt Berechtigung ${needed}` });
    (req as GuildRequest).guild = guild;
    (req as GuildRequest).access = level;
    next();
  };
}

export async function audit(req: GuildRequest, action: string, details: Record<string, unknown> = {}) {
  await prisma.dashboardAudit.create({ data: { guildId: req.guild.id, userId: req.user.userId, action, details: details as object } }).catch(() => {});
}
