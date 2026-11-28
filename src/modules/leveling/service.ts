import type { GuildMember } from 'discord.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import type { BotContext } from '../../core/types.js';
import { canManageRole } from '../../lib/permissions.js';
import { renderTemplate, neutralizeMassMentions } from '../../lib/template.js';
import { levelFromXp, progress } from './xp.js';

export interface LevelingConfig {
  xpMin: number;
  xpMax: number;
  cooldownSeconds: number;
  voiceXpPerMinute: number;
  levelUpMessage: string;
  levelUpTarget: 'current' | 'dm' | 'none' | 'channel';
  levelUpChannelId: string | null;
  ignoredChannels: string[];
  ignoredRoles: string[];
  roleBoosts: { roleId: string; multiplier: number }[];
  channelBoosts: { channelId: string; multiplier: number }[];
  stackRewards: boolean;
  cardAccent: string;
}

export async function getRank(guildId: string, userId: string): Promise<number> {
  const me = await prisma.memberLevel.findUnique({ where: { guildId_userId: { guildId, userId } } });
  if (!me) return 0;
  const higher = await prisma.memberLevel.count({ where: { guildId, xp: { gt: me.xp } } });
  return higher + 1;
}

export async function leaderboard(guildId: string, take = 10, skip = 0) {
  const [rows, total] = await Promise.all([
    prisma.memberLevel.findMany({ where: { guildId }, orderBy: [{ xp: 'desc' }, { userId: 'asc' }], take, skip }),
    prisma.memberLevel.count({ where: { guildId } }),
  ]);
  return { rows, total };
}

/**
 * Vergibt XP atomar unter Beachtung des Cooldowns.
 * Liefert neues Level, falls ein Level-Up stattfand.
 */
export async function grantMessageXp(guildId: string, userId: string, amount: number, cooldownSeconds: number) {
  await ensureGuild(guildId);
  await prisma.memberLevel.upsert({
    where: { guildId_userId: { guildId, userId } },
    create: { guildId, userId },
    update: {},
  });
  const cutoff = new Date(Date.now() - cooldownSeconds * 1000);
  const res = await prisma.memberLevel.updateMany({
    where: { guildId, userId, OR: [{ lastXpAt: null }, { lastXpAt: { lt: cutoff } }] },
    data: { xp: { increment: amount }, messages: { increment: 1 }, lastXpAt: new Date() },
  });
  if (res.count === 0) {
    await prisma.memberLevel.update({ where: { guildId_userId: { guildId, userId } }, data: { messages: { increment: 1 } } });
    return null;
  }
  return syncLevel(guildId, userId);
}

/** Gleicht das gespeicherte Level mit den XP ab. Gibt {oldLevel,newLevel} zurück, wenn sich etwas geändert hat. */
export async function syncLevel(guildId: string, userId: string) {
  const row = await prisma.memberLevel.findUnique({ where: { guildId_userId: { guildId, userId } } });
  if (!row) return null;
  const lvl = levelFromXp(row.xp);
  if (lvl === row.level) return null;
  await prisma.memberLevel.update({ where: { guildId_userId: { guildId, userId } }, data: { level: lvl } });
  return { oldLevel: row.level, newLevel: lvl, xp: row.xp };
}

/** Manuelle XP-Anpassung durch Admins. mode: add | remove | set */
export async function adjustXp(guildId: string, userId: string, mode: 'add' | 'remove' | 'set', amount: number) {
  await ensureGuild(guildId);
  const row = await prisma.memberLevel.upsert({ where: { guildId_userId: { guildId, userId } }, create: { guildId, userId }, update: {} });
  const xp = Math.max(0, mode === 'set' ? amount : mode === 'add' ? row.xp + amount : row.xp - amount);
  await prisma.memberLevel.update({ where: { guildId_userId: { guildId, userId } }, data: { xp } });
  const change = await syncLevel(guildId, userId);
  return { xp, level: levelFromXp(xp), change };
}

/** Setzt Belohnungsrollen passend zum Level (inkl. Entfernen bei "nicht stapeln"). */
export async function applyRewards(ctx: BotContext, member: GuildMember, level: number, stack: boolean) {
  const rewards = await prisma.levelReward.findMany({ where: { guildId: member.guild.id }, orderBy: { level: 'asc' } });
  if (!rewards.length) return;
  const me = member.guild.members.me;
  const earned = rewards.filter((r) => r.level <= level);
  const topLevel = earned.length ? earned[earned.length - 1]!.level : -1;
  const shouldHave = new Set(
    earned.filter((r) => (stack && !r.removeOnHigher) || r.level === topLevel).map((r) => r.roleId),
  );
  const add = [...shouldHave].filter((id) => !member.roles.cache.has(id) && canManageRole(me, id));
  const remove = rewards.map((r) => r.roleId).filter((id) => !shouldHave.has(id) && member.roles.cache.has(id) && canManageRole(me, id));
  if (add.length) await member.roles.add(add, `Level-Belohnung (Level ${level})`).catch((err) => ctx.logger.warn({ err }, 'Rolle konnte nicht vergeben werden'));
  if (remove.length) await member.roles.remove(remove, 'Level-Belohnung ersetzt').catch(() => {});
}

export async function announceLevelUp(ctx: BotContext, member: GuildMember, level: number, cfg: LevelingConfig, channelId: string | null) {
  if (cfg.levelUpTarget === 'none') return;
  const text = neutralizeMassMentions(renderTemplate(cfg.levelUpMessage, {
    user: `<@${member.id}>`, 'user.name': member.displayName, 'user.id': member.id,
    level, server: member.guild.name, rank: await getRank(member.guild.id, member.id),
  }));
  if (cfg.levelUpTarget === 'dm') {
    await member.send(text).catch(() => {});
    return;
  }
  const target = cfg.levelUpTarget === 'channel' && cfg.levelUpChannelId ? cfg.levelUpChannelId : channelId;
  if (!target) return;
  const ch = member.guild.channels.cache.get(target);
  if (ch?.isTextBased()) await ch.send({ content: text, allowedMentions: { users: [member.id] } }).catch(() => {});
}

export async function handleLevelChange(ctx: BotContext, member: GuildMember, change: { oldLevel: number; newLevel: number }, cfg: LevelingConfig, channelId: string | null) {
  await applyRewards(ctx, member, change.newLevel, cfg.stackRewards);
  if (change.newLevel > change.oldLevel) {
    await announceLevelUp(ctx, member, change.newLevel, cfg, channelId);
    ctx.bus.emit('levelUp', { guildId: member.guild.id, userId: member.id, level: change.newLevel, channelId });
  }
  ctx.bus.publish(member.guild.id, 'leveling:updated', { userId: member.id, level: change.newLevel });
}

export { progress };
