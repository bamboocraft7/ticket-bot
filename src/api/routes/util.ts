import type { Request } from 'express';
import { z } from 'zod';
import type { GuildRequest } from '../access.js';

export const snowflake = z.string().regex(/^\d{17,20}$/, 'Ungültige Discord-ID');
export const g = (req: Request) => req as GuildRequest;

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function notFound(what = 'Eintrag'): never {
  throw new HttpError(404, `${what} nicht gefunden`);
}

/** Prüft, ob eine Kanal-/Rollen-ID wirklich zu diesem Server gehört (kein Cross-Guild-Zugriff). */
export function assertChannel(req: GuildRequest, id: string | null | undefined) {
  if (!id) return;
  const ch = req.guild.channels.cache.get(id);
  if (!ch) throw new HttpError(400, `Kanal ${id} existiert auf diesem Server nicht`);
}
export function assertRole(req: GuildRequest, id: string | null | undefined) {
  if (!id) return;
  if (!req.guild.roles.cache.has(id)) throw new HttpError(400, `Rolle ${id} existiert auf diesem Server nicht`);
}

export const page = z.object({
  page: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
