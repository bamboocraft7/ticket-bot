/**
 * Integrationstest: echte Express-App + echte PostgreSQL-Datenbank + echter (nicht eingeloggter) discord.js-Client
 * mit einem simulierten Server im Cache. Wird übersprungen, wenn keine DATABASE_URL gesetzt ist.
 */
import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Collection } from 'discord.js';

const hasDb = !!process.env.DATABASE_URL;
const d = hasDb ? describe : describe.skip;

const GUILD = `9${Date.now()}`.padEnd(18, '0').slice(0, 18);
const OWNER = '111111111111111111';
const STRANGER = '222222222222222222';
const CHANNEL = '333333333333333333';
const ROLE = '444444444444444444';
const P1 = '555555555555555551';
const P2 = '555555555555555552';

const cfg = {
  DISCORD_TOKEN: 'x'.repeat(30), DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 's', DEV_GUILD_ID: '',
  DATABASE_URL: process.env.DATABASE_URL!, PORT: 0, PUBLIC_URL: 'http://localhost:3999', SESSION_SECRET: 'z'.repeat(40),
  ENCRYPTION_KEY: 'a'.repeat(64), BOT_OWNER_IDS: '', LOG_LEVEL: 'error' as const, NODE_ENV: 'test' as const, ownerIds: [],
};

d('Dashboard-API (Integration)', () => {
  let server: Server;
  let base = '';
  let cookie = '';
  let strangerCookie = '';
  let prisma: typeof import('../src/lib/prisma.js').prisma;

  beforeAll(async () => {
    process.env.LOG_LEVEL = 'error';
    ({ prisma } = await import('../src/lib/prisma.js'));
    const { buildBot } = await import('../src/bot.js');
    const { createApp } = await import('../src/api/server.js');
    const { signSession } = await import('../src/api/auth.js');
    const bot = buildBot();
    const channels = new Collection<string, any>([[CHANNEL, { id: CHANNEL, name: 'allgemein', type: 0, parentId: null, rawPosition: 0, permissionsFor: () => null }]]);
    const roles = new Collection<string, any>([[ROLE, { id: ROLE, name: 'Champion', hexColor: '#ffcc00', position: 1, managed: false }]]);
    const fakeGuild: any = {
      id: GUILD, name: 'Testserver', ownerId: OWNER, memberCount: 42, iconURL: () => null,
      channels: { cache: channels }, roles: { cache: roles },
      members: { me: null, cache: new Collection(), fetch: async () => { throw new Error('unknown member'); } },
    };
    bot.client.guilds.cache.set(GUILD, fakeGuild);
    server = createApp(bot, cfg).listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [id, userId] of [[`s-${GUILD}`, OWNER], [`t-${GUILD}`, STRANGER]] as const) {
      await prisma.dashboardSession.create({ data: { id, userId, username: 'Test', accessTokenEnc: 'x', refreshTokenEnc: 'x', tokenExpiresAt: new Date(Date.now() + 3600_000), expiresAt: new Date(Date.now() + 3600_000) } });
    }
    cookie = `voxel_session=${await signSession(cfg, `s-${GUILD}`)}`;
    strangerCookie = `voxel_session=${await signSession(cfg, `t-${GUILD}`)}`;
  });

  afterAll(async () => {
    server?.close();
    if (!prisma) return;
    await prisma.guild.deleteMany({ where: { id: GUILD } });
    await prisma.caseCounter.deleteMany({ where: { guildId: GUILD } });
    await prisma.dashboardSession.deleteMany({ where: { id: { in: [`s-${GUILD}`, `t-${GUILD}`] } } });
    await prisma.$disconnect();
  });

  const call = (method: string, path: string, body?: unknown, opts: { cookie?: string; csrf?: boolean } = {}) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(opts.csrf === false ? {} : { 'X-Requested-With': 'voxel' }), ...(opts.cookie !== '' ? { Cookie: opts.cookie ?? cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it('liefert den Bot-Status öffentlich', async () => {
    const r = await call('GET', '/api/status', undefined, { cookie: '' });
    expect(r.status).toBe(200);
    expect((await r.json()).modules).toHaveLength(7);
  });

  it('verlangt Login', async () => {
    expect((await call('GET', `/api/guilds/${GUILD}`, undefined, { cookie: '' })).status).toBe(401);
    expect((await call('GET', `/api/guilds/${GUILD}`, undefined, { cookie: 'voxel_session=gefälscht' })).status).toBe(401);
  });

  it('blockiert schreibende Anfragen ohne CSRF-Header', async () => {
    expect((await call('PUT', `/api/guilds/${GUILD}/modules/leveling`, { enabled: false }, { csrf: false })).status).toBe(403);
  });

  it('verweigert fremden Benutzern den Zugriff', async () => {
    expect((await call('GET', `/api/guilds/${GUILD}`, undefined, { cookie: strangerCookie })).status).toBe(403);
  });

  it('zeigt dem Eigentümer den Server mit Modulen', async () => {
    const r = await call('GET', `/api/guilds/${GUILD}`);
    expect(r.status).toBe(200);
    const g = await r.json();
    expect(g.access).toBe('ADMIN');
    expect(g.channels[0].name).toBe('allgemein');
    expect(g.modules.map((m: any) => m.name)).toContain('scoreboards');
  });

  it('schaltet Module und validiert Konfigurationen', async () => {
    expect((await call('PUT', `/api/guilds/${GUILD}/modules/leveling`, { enabled: false })).status).toBe(200);
    const row = await prisma.guildModule.findUnique({ where: { guildId_module: { guildId: GUILD, module: 'leveling' } } });
    expect(row?.enabled).toBe(false);
    expect((await call('PUT', `/api/guilds/${GUILD}/modules/core`, { enabled: false })).status).toBe(400); // Kern-Modul ist nicht schaltbar
  });

  it('lehnt ungültige und serverfremde Konfiguration ab', async () => {
    const bad = await call('PATCH', `/api/guilds/${GUILD}/modules/leveling/config`, { xpMin: -5 });
    expect(bad.status).toBe(400);
    expect((await bad.json()).issues[0].path).toBe('xpMin');
    const foreign = await call('PATCH', `/api/guilds/${GUILD}/modules/leveling/config`, { levelUpChannelId: '999999999999999999' });
    expect(foreign.status).toBe(400);
    const ok = await call('PATCH', `/api/guilds/${GUILD}/modules/leveling/config`, { xpMin: 5, xpMax: 10, levelUpChannelId: CHANNEL });
    expect(ok.status).toBe(200);
    expect((await ok.json()).config).toMatchObject({ xpMin: 5, xpMax: 10, cooldownSeconds: 60 });
  });

  it('weist gefährliche Regex-Regeln zurück', async () => {
    const r = await call('POST', `/api/guilds/${GUILD}/moderation/automod`, { name: 'x', type: 'CUSTOM_REGEX', config: { pattern: '(a+)+$' }, actions: ['DELETE'] });
    expect(r.status).toBe(400);
    const ok = await call('POST', `/api/guilds/${GUILD}/moderation/automod/defaults`, {});
    expect((await ok.json()).created).toBeGreaterThan(3);
  });

  it('verbucht ELO-Matches transaktional und zeigt sie öffentlich', async () => {
    const create = await call('POST', `/api/guilds/${GUILD}/scoreboards`, { name: 'Minecraft PvP', type: 'ELO', game: 'Minecraft' });
    expect(create.status).toBe(201);
    const board = await create.json();
    const m = await call('POST', `/api/guilds/${GUILD}/scoreboards/${board.id}/matches`, { teams: [[P1], [P2]], winningTeam: 0, scoreText: '3:1' });
    expect(m.status).toBe(201);
    const dup = await call('POST', `/api/guilds/${GUILD}/scoreboards/${board.id}/matches`, { teams: [[P1], [P1]], winningTeam: 0 });
    expect(dup.status).toBe(400);
    const standings = await (await call('GET', `/api/guilds/${GUILD}/scoreboards/${board.id}/standings`)).json();
    expect(standings[0]).toMatchObject({ userId: P1, rating: 1016, wins: 1, place: 1 });
    expect(standings[1]).toMatchObject({ userId: P2, rating: 984, losses: 1 });
    const pub = await call('GET', `/api/public/${GUILD}/boards/${board.id}`, undefined, { cookie: '' });
    expect(pub.status).toBe(200);
    expect((await pub.json()).rows).toHaveLength(2);
  });

  it('erstellt Workflows nur mit Rollen dieses Servers', async () => {
    const bad = await call('POST', `/api/guilds/${GUILD}/automation/workflows`, { name: 'Neulinge', trigger: 'MEMBER_JOIN', actions: [{ type: 'ADD_ROLE', roleId: '999999999999999999' }] });
    expect(bad.status).toBe(400);
    const ok = await call('POST', `/api/guilds/${GUILD}/automation/workflows`, { name: 'Neulinge', trigger: 'MEMBER_JOIN', conditions: [{ type: 'IS_BOT', value: false }], actions: [{ type: 'ADD_ROLE', roleId: ROLE }] });
    expect(ok.status).toBe(201);
  });

  it('protokolliert Dashboard-Änderungen', async () => {
    const audit = await (await call('GET', `/api/guilds/${GUILD}/audit`)).json();
    expect(audit.map((a: any) => a.action)).toEqual(expect.arrayContaining(['module.toggle', 'module.config', 'scoreboard.create']));
  });
});
