import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { prisma } from '../lib/prisma.js';
import { decrypt, encrypt, randomToken } from '../lib/crypto.js';
import type { AppConfig } from '../config.js';
import { logger } from '../lib/logger.js';

const DISCORD_API = 'https://discord.com/api/v10';
export const SESSION_COOKIE = 'voxel_session';
const STATE_COOKIE = 'voxel_oauth_state';
const SESSION_DAYS = 7;

export interface SessionUser { sessionId: string; userId: string; username: string; avatar: string | null }
export interface AuthedRequest extends Request { user: SessionUser }

export function secretKey(cfg: AppConfig) {
  return new TextEncoder().encode(cfg.SESSION_SECRET);
}

export async function signSession(cfg: AppConfig, sessionId: string) {
  return new SignJWT({ sid: sessionId }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(`${SESSION_DAYS}d`).sign(secretKey(cfg));
}

/** Liest & verifiziert das Session-Cookie. Gibt null zurück, wenn ungültig/abgelaufen. */
export async function resolveSession(cfg: AppConfig, token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey(cfg), { algorithms: ['HS256'] });
    const sid = typeof payload.sid === 'string' ? payload.sid : null;
    if (!sid) return null;
    const s = await prisma.dashboardSession.findUnique({ where: { id: sid } });
    if (!s || s.expiresAt < new Date()) return null;
    return { sessionId: s.id, userId: s.userId, username: s.username, avatar: s.avatar };
  } catch {
    return null;
  }
}

export function requireAuth(cfg: AppConfig) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = await resolveSession(cfg, req.cookies?.[SESSION_COOKIE]);
    if (!user) return res.status(401).json({ error: 'Nicht angemeldet' });
    (req as AuthedRequest).user = user;
    next();
  };
}

async function discordFetch<T>(path: string, accessToken: string): Promise<T> {
  const res = await fetch(`${DISCORD_API}${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after') ?? '1');
    await new Promise((r) => setTimeout(r, Math.min(retry, 5) * 1000));
    return discordFetch(path, accessToken);
  }
  if (!res.ok) throw new Error(`Discord API ${path}: ${res.status}`);
  return res.json() as Promise<T>;
}

async function tokenRequest(cfg: AppConfig, params: Record<string, string>) {
  const body = new URLSearchParams({ client_id: cfg.DISCORD_CLIENT_ID, client_secret: cfg.DISCORD_CLIENT_SECRET, ...params });
  const res = await fetch(`${DISCORD_API}/oauth2/token`, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  if (!res.ok) throw new Error(`OAuth2-Token-Fehler ${res.status}`);
  return res.json() as Promise<{ access_token: string; refresh_token: string; expires_in: number }>;
}

/** Liefert ein gültiges Access-Token (erneuert es bei Bedarf per Refresh-Token). */
export async function accessTokenFor(cfg: AppConfig, sessionId: string): Promise<string> {
  const s = await prisma.dashboardSession.findUniqueOrThrow({ where: { id: sessionId } });
  if (s.tokenExpiresAt.getTime() - 60_000 > Date.now()) return decrypt(s.accessTokenEnc, cfg.ENCRYPTION_KEY);
  const t = await tokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: decrypt(s.refreshTokenEnc, cfg.ENCRYPTION_KEY) });
  await prisma.dashboardSession.update({ where: { id: sessionId }, data: {
    accessTokenEnc: encrypt(t.access_token, cfg.ENCRYPTION_KEY), refreshTokenEnc: encrypt(t.refresh_token, cfg.ENCRYPTION_KEY),
    tokenExpiresAt: new Date(Date.now() + t.expires_in * 1000),
  } });
  return t.access_token;
}

export interface PartialGuild { id: string; name: string; icon: string | null; owner: boolean; permissions: string }

const guildListCache = new Map<string, { at: number; guilds: PartialGuild[] }>();

export async function userGuilds(cfg: AppConfig, user: SessionUser): Promise<PartialGuild[]> {
  const hit = guildListCache.get(user.sessionId);
  if (hit && Date.now() - hit.at < 60_000) return hit.guilds;
  const token = await accessTokenFor(cfg, user.sessionId);
  const guilds = await discordFetch<PartialGuild[]>('/users/@me/guilds', token);
  guildListCache.set(user.sessionId, { at: Date.now(), guilds });
  return guilds;
}

export function authRouter(cfg: AppConfig) {
  const r = Router();
  const redirectUri = `${cfg.PUBLIC_URL}/auth/callback`;
  const secure = cfg.PUBLIC_URL.startsWith('https://');
  const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, secure, path: '/' };

  r.get('/login', (_req, res) => {
    const state = randomToken(24);
    res.cookie(STATE_COOKIE, state, { ...cookieOpts, maxAge: 10 * 60_000 });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({ client_id: cfg.DISCORD_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, scope: 'identify guilds', state, prompt: 'none' }).toString();
    res.redirect(url.toString());
  });

  r.get('/callback', async (req, res) => {
    const { code, state } = req.query;
    if (typeof code !== 'string' || typeof state !== 'string' || state !== req.cookies?.[STATE_COOKIE]) {
      return res.status(400).send('Ungültige Anmeldung (State stimmt nicht). Bitte erneut versuchen.');
    }
    res.clearCookie(STATE_COOKIE, cookieOpts);
    try {
      const t = await tokenRequest(cfg, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
      const me = await discordFetch<{ id: string; username: string; global_name: string | null; avatar: string | null }>('/users/@me', t.access_token);
      const sessionId = randomToken(32);
      await prisma.dashboardSession.create({ data: {
        id: sessionId, userId: me.id, username: me.global_name ?? me.username,
        avatar: me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=128` : null,
        accessTokenEnc: encrypt(t.access_token, cfg.ENCRYPTION_KEY), refreshTokenEnc: encrypt(t.refresh_token, cfg.ENCRYPTION_KEY),
        tokenExpiresAt: new Date(Date.now() + t.expires_in * 1000), expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000),
      } });
      res.cookie(SESSION_COOKIE, await signSession(cfg, sessionId), { ...cookieOpts, maxAge: SESSION_DAYS * 86400_000 });
      res.redirect('/#/servers');
    } catch (err) {
      logger.warn({ err }, 'OAuth2-Callback fehlgeschlagen');
      res.status(502).send('Anmeldung bei Discord fehlgeschlagen.');
    }
  });

  r.post('/logout', async (req, res) => {
    const user = await resolveSession(cfg, req.cookies?.[SESSION_COOKIE]);
    if (user) {
      await prisma.dashboardSession.delete({ where: { id: user.sessionId } }).catch(() => {});
      guildListCache.delete(user.sessionId);
    }
    res.clearCookie(SESSION_COOKIE, cookieOpts);
    res.json({ ok: true });
  });
  return r;
}
