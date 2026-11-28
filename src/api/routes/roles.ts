import { Router } from 'express';
import { z } from 'zod';
import type { Bot } from '../../bot.js';
import type { AppConfig } from '../../config.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import { audit, requireGuild } from '../access.js';
import { publishMenu } from '../../modules/roles/service.js';
import { HttpError, assertChannel, assertRole, g, notFound, snowflake } from './util.js';

const optionBody = z.object({
  roleId: snowflake,
  label: z.string().min(1).max(80),
  emoji: z.string().max(64).nullable().default(null),
  description: z.string().max(100).nullable().default(null),
  style: z.number().int().min(1).max(4).default(2),
});

const menuBody = z.object({
  type: z.enum(['REACTION', 'BUTTON', 'SELECT']),
  channelId: snowflake,
  title: z.string().min(1).max(200),
  description: z.string().max(2000).default(''),
  color: z.number().int().min(0).max(0xffffff).default(0x5865f2),
  exclusive: z.boolean().default(false),
  minValues: z.number().int().min(0).max(25).default(0),
  maxValues: z.number().int().min(1).max(25).nullable().default(null),
  requiredRoleId: snowflake.nullable().default(null),
  options: z.array(optionBody).max(25).default([]),
});

export function rolesRouter(bot: Bot, cfg: AppConfig) {
  const r = Router({ mergeParams: true });
  const view = requireGuild(bot, cfg, 'VIEWER');
  const edit = requireGuild(bot, cfg, 'EDITOR');

  const validate = (req: any, body: Partial<z.infer<typeof menuBody>>) => {
    assertChannel(g(req), body.channelId);
    assertRole(g(req), body.requiredRoleId);
    for (const o of body.options ?? []) assertRole(g(req), o.roleId);
    if (body.type === 'REACTION' && body.options?.some((o) => !o.emoji)) throw new HttpError(400, 'Reaktionsmenüs brauchen für jede Rolle ein Emoji');
    const roles = body.options?.map((o) => o.roleId) ?? [];
    if (new Set(roles).size !== roles.length) throw new HttpError(400, 'Jede Rolle darf nur einmal vorkommen');
  };

  r.get('/menus', view, async (req, res) => {
    res.json(await prisma.roleMenu.findMany({ where: { guildId: g(req).guild.id }, include: { options: { orderBy: { position: 'asc' } } }, orderBy: { createdAt: 'asc' } }));
  });

  r.post('/menus', edit, async (req, res) => {
    const { options, ...body } = menuBody.parse(req.body);
    validate(req, { ...body, options });
    await ensureGuild(g(req).guild.id);
    const menu = await prisma.roleMenu.create({ data: { ...body, guildId: g(req).guild.id, options: { create: options.map((o, idx) => ({ ...o, position: idx })) } }, include: { options: true } });
    await audit(g(req), 'rolemenu.create', { id: menu.id });
    res.status(201).json(menu);
  });

  r.put('/menus/:id', edit, async (req, res) => {
    const { options, ...body } = menuBody.parse(req.body);
    const existing = await prisma.roleMenu.findFirst({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    if (!existing) notFound('Menü');
    validate(req, { ...body, options });
    const channelChanged = existing.channelId !== body.channelId || existing.type !== body.type;
    const menu = await prisma.$transaction(async (tx) => {
      await tx.roleMenuOption.deleteMany({ where: { menuId: existing.id } });
      return tx.roleMenu.update({
        where: { id: existing.id },
        data: { ...body, ...(channelChanged ? { messageId: null } : {}), options: { create: options.map((o, idx) => ({ ...o, position: idx })) } },
        include: { options: true },
      });
    });
    if (existing.messageId && !channelChanged) await publishMenu(bot.ctx, g(req).guild.id, menu.id).catch(() => {});
    await audit(g(req), 'rolemenu.update', { id: menu.id });
    res.json(menu);
  });

  r.post('/menus/:id/publish', edit, async (req, res) => {
    const menu = await prisma.roleMenu.findFirst({ where: { id: String(req.params.id), guildId: g(req).guild.id }, include: { options: true } });
    if (!menu) notFound('Menü');
    if (!menu.options.length) throw new HttpError(400, 'Das Menü hat keine Rollen');
    try {
      const msg = await publishMenu(bot.ctx, g(req).guild.id, menu.id);
      await audit(g(req), 'rolemenu.publish', { id: menu.id });
      res.json({ url: msg.url });
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  });

  r.delete('/menus/:id', edit, async (req, res) => {
    const menu = await prisma.roleMenu.findFirst({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    if (!menu) notFound('Menü');
    if (menu.messageId) {
      const ch = await bot.client.channels.fetch(menu.channelId).catch(() => null);
      if (ch && !ch.isDMBased() && ch.isTextBased()) await ch.messages.delete(menu.messageId).catch(() => {});
    }
    await prisma.roleMenu.delete({ where: { id: menu.id } });
    await audit(g(req), 'rolemenu.delete', { id: menu.id });
    res.json({ ok: true });
  });

  // Autorollen
  r.get('/autoroles', view, async (req, res) => res.json(await prisma.autoRole.findMany({ where: { guildId: g(req).guild.id } })));
  r.post('/autoroles', edit, async (req, res) => {
    const body = z.object({ roleId: snowflake, target: z.enum(['ALL', 'HUMANS', 'BOTS']).default('ALL'), delaySeconds: z.number().int().min(0).max(604800).default(0) }).parse(req.body);
    assertRole(g(req), body.roleId);
    await ensureGuild(g(req).guild.id);
    const row = await prisma.autoRole.upsert({ where: { guildId_roleId: { guildId: g(req).guild.id, roleId: body.roleId } }, create: { guildId: g(req).guild.id, ...body }, update: body });
    await audit(g(req), 'autorole.set', body);
    res.json(row);
  });
  r.delete('/autoroles/:id', edit, async (req, res) => {
    await prisma.autoRole.deleteMany({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    res.json({ ok: true });
  });

  // Bedingte Rollen
  r.get('/conditional', view, async (req, res) => res.json(await prisma.conditionalRole.findMany({ where: { guildId: g(req).guild.id } })));
  r.post('/conditional', edit, async (req, res) => {
    const body = z.object({ roleId: snowflake, condition: z.enum(['MEMBER_DAYS', 'MESSAGE_COUNT', 'LEVEL', 'HAS_ROLE']), value: z.string().min(1).max(20), removeIfUnmet: z.boolean().default(false) }).parse(req.body);
    assertRole(g(req), body.roleId);
    if (body.condition === 'HAS_ROLE') assertRole(g(req), body.value);
    else if (!/^\d{1,7}$/.test(body.value)) throw new HttpError(400, 'Wert muss eine Zahl sein');
    await ensureGuild(g(req).guild.id);
    const row = await prisma.conditionalRole.create({ data: { guildId: g(req).guild.id, ...body } });
    await audit(g(req), 'condrole.create', body);
    res.status(201).json(row);
  });
  r.delete('/conditional/:id', edit, async (req, res) => {
    await prisma.conditionalRole.deleteMany({ where: { id: String(req.params.id), guildId: g(req).guild.id } });
    res.json({ ok: true });
  });
  return r;
}
