import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { Server as IOServer } from 'socket.io';
import { ZodError } from 'zod';
import { PermissionFlagsBits } from 'discord.js';
import type { Bot } from '../bot.js';
import type { AppConfig } from '../config.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import type { LiveMessage } from '../core/bus.js';
import { SESSION_COOKIE, authRouter, requireAuth, resolveSession, userGuilds, type AuthedRequest } from './auth.js';
import { accessLevel } from './access.js';
import { guildRouter } from './routes/guilds.js';
import { eventsRouter } from './routes/events.js';
import { levelingRouter } from './routes/leveling.js';
import { moderationRouter } from './routes/moderation.js';
import { rolesRouter } from './routes/roles.js';
import { scoreboardsRouter } from './routes/scoreboards.js';
import { automationRouter } from './routes/automation.js';
import { publicRouter } from './routes/public.js';
import { HttpError } from './routes/util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(here, '../../public');

/** Einladungs-Berechtigungen, die der Bot für alle Module benötigt */
export const INVITE_PERMISSIONS =
  PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.KickMembers | PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.AttachFiles | PermissionFlagsBits.ReadMessageHistory | PermissionFlagsBits.AddReactions |
  PermissionFlagsBits.UseExternalEmojis | PermissionFlagsBits.ManageGuild | PermissionFlagsBits.MentionEveryone | PermissionFlagsBits.ViewAuditLog;

export function botStatus(bot: Bot) {
  const c = bot.client;
  return {
    online: c.isReady(),
    tag: c.user?.tag ?? null,
    avatar: c.user?.displayAvatarURL({ size: 128 }) ?? null,
    ping: c.ws.ping,
    guilds: c.guilds.cache.size,
    users: c.guilds.cache.reduce((a, gd) => a + gd.memberCount, 0),
    uptimeSec: Math.floor((Date.now() - bot.startedAt) / 1000),
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    modules: bot.manager.healthReport(),
  };
}

export function createApp(bot: Bot, cfg: AppConfig) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https://cdn.discordapp.com', 'https://media.discordapp.net'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        scriptSrc: ["'self'"],
      },
    },
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/auth', rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false }));

  // CSRF-Schutz: schreibende API-Aufrufe nur von der eigenen Origin + mit Custom-Header
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin && origin !== new URL(cfg.PUBLIC_URL).origin) return res.status(403).json({ error: 'Ungültige Herkunft' });
    if (req.get('x-requested-with') !== 'voxel') return res.status(403).json({ error: 'CSRF-Prüfung fehlgeschlagen' });
    next();
  });

  app.get('/healthz', async (_req, res) => {
    const db = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
    res.status(db && bot.client.isReady() ? 200 : 503).json({ db, discord: bot.client.isReady() });
  });

  app.use('/auth', authRouter(cfg));
  app.use('/api/public', publicRouter(bot));
  app.get('/api/status', (_req, res) => res.json(botStatus(bot)));
  app.get('/api/invite', (_req, res) => {
    res.json({ url: `https://discord.com/oauth2/authorize?client_id=${cfg.DISCORD_CLIENT_ID}&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}` });
  });

  const auth = requireAuth(cfg);
  app.get('/api/me', auth, (req, res) => res.json((req as AuthedRequest).user));

  /** Server, die der Benutzer im Dashboard verwalten darf */
  app.get('/api/guilds', auth, async (req, res) => {
    const user = (req as AuthedRequest).user;
    const list = await userGuilds(cfg, user);
    const out = [];
    for (const gd of list) {
      const perms = BigInt(gd.permissions);
      const canManage = gd.owner || (perms & PermissionFlagsBits.ManageGuild) === PermissionFlagsBits.ManageGuild || (perms & PermissionFlagsBits.Administrator) === PermissionFlagsBits.Administrator;
      const botGuild = bot.client.guilds.cache.get(gd.id);
      let level = canManage ? 'ADMIN' : null;
      if (!level && botGuild) level = await accessLevel(bot, cfg, botGuild, user.userId);
      if (!level) continue;
      out.push({ id: gd.id, name: gd.name, icon: gd.icon ? `https://cdn.discordapp.com/icons/${gd.id}/${gd.icon}.png?size=128` : null, botPresent: !!botGuild, access: level, memberCount: botGuild?.memberCount ?? null });
    }
    out.sort((a, b) => Number(b.botPresent) - Number(a.botPresent) || a.name.localeCompare(b.name));
    res.json(out);
  });

  const base = '/api/guilds/:guildId';
  app.use(base, auth);
  app.use(`${base}/events`, eventsRouter(bot, cfg));
  app.use(`${base}/leveling`, levelingRouter(bot, cfg));
  app.use(`${base}/moderation`, moderationRouter(bot, cfg));
  app.use(`${base}/roles`, rolesRouter(bot, cfg));
  app.use(`${base}/scoreboards`, scoreboardsRouter(bot, cfg));
  app.use(`${base}/automation`, automationRouter(bot, cfg));
  app.use(base, guildRouter(bot, cfg));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Nicht gefunden' }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: '1h' }));

  // zentrale Fehlerbehandlung – keine internen Details an Clients
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) return res.status(400).json({ error: 'Ungültige Eingabe', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if ((err as { type?: string }).type === 'entity.parse.failed') return res.status(400).json({ error: 'Ungültiges JSON' });
    logger.error({ err, path: req.path }, 'API-Fehler');
    res.status(500).json({ error: 'Interner Fehler' });
  });
  return app;
}

/** Live-Updates per WebSocket (socket.io): Bot-Status global, Moduländerungen pro Server-Raum. */
function attachRealtime(server: Server, bot: Bot, cfg: AppConfig) {
  const io = new IOServer(server, { cors: { origin: new URL(cfg.PUBLIC_URL).origin, credentials: true }, serveClient: true });
  io.use(async (socket, next) => {
    const cookies = Object.fromEntries((socket.handshake.headers.cookie ?? '').split(';').map((c) => c.trim().split('=').map(decodeURIComponent)).filter((x) => x.length === 2));
    const user = await resolveSession(cfg, cookies[SESSION_COOKIE]);
    if (!user) return next(new Error('unauthorized'));
    socket.data.user = user;
    next();
  });
  io.on('connection', (socket) => {
    socket.emit('status', botStatus(bot));
    socket.on('subscribe', async (guildId: unknown) => {
      if (typeof guildId !== 'string' || !/^\d{17,20}$/.test(guildId)) return;
      const guild = bot.client.guilds.cache.get(guildId);
      if (!guild || !(await accessLevel(bot, cfg, guild, socket.data.user.userId))) return;
      for (const room of socket.rooms) if (room.startsWith('guild:')) socket.leave(room);
      socket.join(`guild:${guildId}`);
    });
  });
  bot.ctx.bus.on('live', (m: LiveMessage) => {
    if (m.guildId) io.to(`guild:${m.guildId}`).emit('live', m);
    else io.emit('live', m);
  });
  const timer = setInterval(() => io.emit('status', botStatus(bot)), 10_000);
  return { io, timer };
}

export async function startApi(bot: Bot, cfg: AppConfig) {
  const app = createApp(bot, cfg);
  const server = createServer(app);
  const { io, timer } = attachRealtime(server, bot, cfg);
  await new Promise<void>((resolve) => server.listen(cfg.PORT, resolve));
  logger.info(`Dashboard & API: ${cfg.PUBLIC_URL} (Port ${cfg.PORT})`);
  // abgelaufene Sessions regelmäßig entfernen
  const cleanup = setInterval(() => void prisma.dashboardSession.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => {}), 3600_000);
  return {
    close() {
      clearInterval(timer);
      clearInterval(cleanup);
      io.close();
      server.close();
    },
  };
}
