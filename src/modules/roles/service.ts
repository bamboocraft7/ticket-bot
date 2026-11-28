import {
  ActionRowBuilder, ButtonBuilder, EmbedBuilder, type GuildMember, StringSelectMenuBuilder,
} from 'discord.js';
import { prisma } from '../../lib/prisma.js';
import type { BotContext } from '../../core/types.js';
import { canManageRole } from '../../lib/permissions.js';
import { clip } from '../../lib/embeds.js';
import { computeRoleChanges, conditionMet, emojiKey, parseComponentEmoji } from './logic.js';

export async function getMenu(guildId: string, id: string) {
  return prisma.roleMenu.findFirst({ where: { id, guildId }, include: { options: { orderBy: { position: 'asc' } } } });
}

type MenuWithOptions = NonNullable<Awaited<ReturnType<typeof getMenu>>>;

export function buildMenuMessage(menu: MenuWithOptions) {
  const embed = new EmbedBuilder().setColor(menu.color).setTitle(clip(menu.title, 256));
  const lines = menu.options.map((o) => `${o.emoji ? `${o.emoji} ` : ''}<@&${o.roleId}>${o.description ? ` – ${o.description}` : ''}`);
  const hint = menu.type === 'REACTION' ? 'Reagiere mit dem passenden Emoji.' : menu.type === 'BUTTON' ? 'Klicke einen Button (erneut klicken entfernt die Rolle).' : 'Wähle im Menü aus – abgewählte Rollen werden entfernt.';
  embed.setDescription(clip(`${menu.description ? `${menu.description}\n\n` : ''}${lines.join('\n')}\n\n*${hint}${menu.exclusive ? ' Nur eine Rolle gleichzeitig.' : ''}*`, 4000));
  if (menu.requiredRoleId) embed.setFooter({ text: 'Nur für Mitglieder mit der erforderlichen Rolle.' });

  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (menu.type === 'BUTTON') {
    for (let r = 0; r < menu.options.length && r < 25; r += 5) {
      components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(menu.options.slice(r, r + 5).map((o) => {
        const b = new ButtonBuilder().setCustomId(`roles:btn:${menu.id}:${o.roleId}`).setLabel(clip(o.label, 80)).setStyle(o.style as 1 | 2 | 3 | 4);
        const em = parseComponentEmoji(o.emoji);
        if (em) b.setEmoji(em as any);
        return b;
      })));
    }
  } else if (menu.type === 'SELECT' && menu.options.length) {
    const max = menu.exclusive ? 1 : Math.min(menu.maxValues ?? menu.options.length, menu.options.length, 25);
    const select = new StringSelectMenuBuilder().setCustomId(`roles:sel:${menu.id}`).setPlaceholder('Rollen auswählen …')
      .setMinValues(Math.min(menu.minValues, max)).setMaxValues(max)
      .addOptions(menu.options.slice(0, 25).map((o) => {
        const opt: any = { label: clip(o.label, 100), value: o.roleId };
        if (o.description) opt.description = clip(o.description, 100);
        const em = parseComponentEmoji(o.emoji);
        if (em) opt.emoji = em;
        return opt;
      }));
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`roles:clear:${menu.id}`).setLabel('Alle entfernen').setStyle(2),
    ));
  }
  return { embeds: [embed], components };
}

/** Postet bzw. aktualisiert die Rollenmenü-Nachricht. */
export async function publishMenu(ctx: BotContext, guildId: string, menuId: string) {
  const menu = await getMenu(guildId, menuId);
  if (!menu) throw new Error('Menü nicht gefunden');
  const ch = await ctx.client.channels.fetch(menu.channelId).catch(() => null);
  if (!ch || ch.isDMBased() || !ch.isTextBased()) throw new Error('Kanal nicht gefunden oder nicht beschreibbar');
  const payload = buildMenuMessage(menu);
  let msg = menu.messageId ? await ch.messages.fetch(menu.messageId).catch(() => null) : null;
  if (msg) await msg.edit(payload);
  else {
    msg = await ch.send(payload);
    await prisma.roleMenu.update({ where: { id: menu.id }, data: { messageId: msg.id } });
  }
  if (menu.type === 'REACTION') {
    for (const o of menu.options) {
      if (!o.emoji) continue;
      const key = emojiKey(o.emoji)!;
      if (!msg.reactions.cache.find((r) => (r.emoji.id ?? r.emoji.name) === key)?.me) {
        await msg.react(key).catch((err) => ctx.logger.warn({ err, emoji: o.emoji }, 'Reaktion fehlgeschlagen'));
      }
    }
  }
  ctx.bus.publish(guildId, 'roles:menu', { menuId });
  return msg;
}

/** Wendet Rollenänderungen an und liefert eine lesbare Zusammenfassung. */
export async function applyMenuSelection(member: GuildMember, menu: MenuWithOptions, selected: string[], mode: 'set' | 'toggle' | 'add' | 'remove') {
  if (menu.requiredRoleId && !member.roles.cache.has(menu.requiredRoleId)) {
    return { ok: false as const, message: `Du benötigst die Rolle <@&${menu.requiredRoleId}> für dieses Menü.` };
  }
  const me = member.guild.members.me;
  const menuRoles = menu.options.map((o) => o.roleId).filter((r) => canManageRole(me, r));
  const changes = computeRoleChanges(menuRoles, [...member.roles.cache.keys()], selected, mode, menu.exclusive);
  if (changes.add.length) await member.roles.add(changes.add, `Rollenmenü ${menu.title}`);
  if (changes.remove.length) await member.roles.remove(changes.remove, `Rollenmenü ${menu.title}`);
  const parts: string[] = [];
  if (changes.add.length) parts.push(`➕ ${changes.add.map((r) => `<@&${r}>`).join(', ')}`);
  if (changes.remove.length) parts.push(`➖ ${changes.remove.map((r) => `<@&${r}>`).join(', ')}`);
  return { ok: true as const, message: parts.join('\n') || 'Keine Änderung.', changes };
}

/** Automatische Rollen bei Beitritt (sofort oder verzögert). */
export async function handleJoinAutoRoles(ctx: BotContext, member: GuildMember) {
  const autos = await prisma.autoRole.findMany({ where: { guildId: member.guild.id } });
  const me = member.guild.members.me;
  const now: string[] = [];
  for (const a of autos) {
    if (a.target === 'HUMANS' && member.user.bot) continue;
    if (a.target === 'BOTS' && !member.user.bot) continue;
    if (!canManageRole(me, a.roleId)) continue;
    if (a.delaySeconds > 0) {
      await prisma.pendingAutoRole.create({ data: { guildId: member.guild.id, userId: member.id, roleId: a.roleId, dueAt: new Date(Date.now() + a.delaySeconds * 1000) } });
    } else now.push(a.roleId);
  }
  if (now.length) await member.roles.add(now, 'Automatische Rolle bei Beitritt').catch((err) => ctx.logger.warn({ err }, 'Autorolle fehlgeschlagen'));
}

export async function processPendingAutoRoles(ctx: BotContext) {
  const due = await prisma.pendingAutoRole.findMany({ where: { dueAt: { lte: new Date() } }, take: 100 });
  for (const p of due) {
    await prisma.pendingAutoRole.delete({ where: { id: p.id } });
    const guild = ctx.client.guilds.cache.get(p.guildId);
    if (!guild || !(await ctx.settings.isEnabled(p.guildId, 'roles'))) continue;
    const member = await guild.members.fetch(p.userId).catch(() => null);
    if (member && canManageRole(guild.members.me, p.roleId)) await member.roles.add(p.roleId, 'Verzögerte Autorolle').catch(() => {});
  }
}

/** Prüft bedingte Rollen für ein Mitglied. */
export async function evaluateConditionalRoles(member: GuildMember, rules?: Awaited<ReturnType<typeof prisma.conditionalRole.findMany>>) {
  const list = rules ?? (await prisma.conditionalRole.findMany({ where: { guildId: member.guild.id } }));
  if (!list.length || member.user.bot) return;
  const lvl = await prisma.memberLevel.findUnique({ where: { guildId_userId: { guildId: member.guild.id, userId: member.id } } });
  const facts = {
    memberDays: member.joinedTimestamp ? (Date.now() - member.joinedTimestamp) / 86400_000 : 0,
    messages: lvl?.messages ?? 0,
    level: lvl?.level ?? 0,
    roles: [...member.roles.cache.keys()],
  };
  const me = member.guild.members.me;
  for (const r of list) {
    if (!canManageRole(me, r.roleId)) continue;
    const met = conditionMet(r.condition, r.value, facts);
    const has = member.roles.cache.has(r.roleId);
    if (met && !has) await member.roles.add(r.roleId, 'Bedingte Rolle erfüllt').catch(() => {});
    else if (!met && has && r.removeIfUnmet) await member.roles.remove(r.roleId, 'Bedingung nicht mehr erfüllt').catch(() => {});
  }
}

export async function processConditionalRoles(ctx: BotContext) {
  const guildIds = (await prisma.conditionalRole.findMany({ distinct: ['guildId'], select: { guildId: true } })).map((g) => g.guildId);
  for (const gid of guildIds) {
    const guild = ctx.client.guilds.cache.get(gid);
    if (!guild || !(await ctx.settings.isEnabled(gid, 'roles'))) continue;
    const rules = await prisma.conditionalRole.findMany({ where: { guildId: gid } });
    // nur gecachte Mitglieder → keine teuren Voll-Fetches großer Server (Rate-Limits)
    for (const member of guild.members.cache.values()) await evaluateConditionalRoles(member, rules);
  }
}
