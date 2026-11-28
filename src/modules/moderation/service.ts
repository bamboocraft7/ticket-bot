import type { CaseType, ModCase } from '@prisma/client';
import { EmbedBuilder, type Guild, type GuildMember, type User } from 'discord.js';
import { prisma, ensureGuild } from '../../lib/prisma.js';
import type { BotContext } from '../../core/types.js';
import { Colors, clip } from '../../lib/embeds.js';
import { formatDuration } from '../../lib/duration.js';
import { escalationFor } from './automod.js';

export interface EscalationStep { warns: number; action: 'TIMEOUT' | 'KICK' | 'BAN'; durationSec: number }

export interface ModerationConfig {
  modLogChannelId: string | null;
  messageLogChannelId: string | null;
  memberLogChannelId: string | null;
  dmOnAction: boolean;
  warnExpiryDays: number; // 0 = nie
  escalation: EscalationStep[];
  raid: {
    enabled: boolean;
    joinThreshold: number;
    windowSeconds: number;
    action: 'NONE' | 'KICK' | 'TIMEOUT' | 'BAN';
    lockdownMinutes: number;
    alertChannelId: string | null;
    raiseVerification: boolean;
  };
  antiBot: { enabled: boolean; allowedBotIds: string[]; minAccountAgeDays: number; action: 'KICK' | 'BAN' };
}

const CASE_COLORS: Partial<Record<CaseType, number>> = {
  WARN: Colors.warn, TIMEOUT: 0xf97316, KICK: 0xef4444, BAN: 0xb91c1c, TEMPBAN: 0xb91c1c, SOFTBAN: 0xdc2626,
  UNBAN: Colors.success, UNTIMEOUT: Colors.success, PURGE: Colors.info, NOTE: Colors.neutral, AUTOMOD: 0xa855f7,
};

export const CASE_LABEL: Record<CaseType, string> = {
  WARN: 'Verwarnung', TIMEOUT: 'Timeout', UNTIMEOUT: 'Timeout aufgehoben', KICK: 'Kick', BAN: 'Bann', SOFTBAN: 'Softban',
  TEMPBAN: 'Temporärer Bann', UNBAN: 'Entbannung', PURGE: 'Nachrichten gelöscht', NOTE: 'Notiz', AUTOMOD: 'AutoMod',
};

/** Nächste fortlaufende Fallnummer pro Server (atomar). */
async function nextCaseNumber(guildId: string): Promise<number> {
  const c = await prisma.caseCounter.upsert({
    where: { guildId }, create: { guildId, value: 1 }, update: { value: { increment: 1 } },
  });
  return c.value;
}

export interface CaseInput {
  guildId: string;
  type: CaseType;
  user: { id: string; tag?: string };
  moderatorId: string;
  reason?: string | null;
  durationSec?: number | null;
  automod?: boolean;
  ruleName?: string | null;
}

/** Legt einen Moderationsfall an und protokolliert ihn im Mod-Log. JEDE Aktion läuft hierüber. */
export async function createCase(ctx: BotContext, input: CaseInput): Promise<ModCase> {
  await ensureGuild(input.guildId);
  const caseNumber = await nextCaseNumber(input.guildId);
  const modCase = await prisma.modCase.create({
    data: {
      guildId: input.guildId,
      caseNumber,
      type: input.type,
      userId: input.user.id,
      userTag: input.user.tag ?? '',
      moderatorId: input.moderatorId,
      reason: clip(input.reason?.trim() || 'Kein Grund angegeben', 1000),
      durationSec: input.durationSec ?? null,
      expiresAt: input.durationSec ? new Date(Date.now() + input.durationSec * 1000) : null,
      active: ['WARN', 'TEMPBAN', 'TIMEOUT', 'BAN'].includes(input.type),
      automod: input.automod ?? false,
      ruleName: input.ruleName ?? null,
    },
  });
  await postModLog(ctx, modCase);
  ctx.bus.publish(input.guildId, 'moderation:case', { caseNumber, type: input.type, userId: input.user.id });
  return modCase;
}

export function caseEmbed(c: ModCase) {
  const e = new EmbedBuilder()
    .setColor(CASE_COLORS[c.type] ?? Colors.neutral)
    .setTitle(`Fall #${c.caseNumber} • ${CASE_LABEL[c.type]}${c.automod ? ' (AutoMod)' : ''}`)
    .addFields(
      { name: 'Benutzer', value: `<@${c.userId}> ${c.userTag ? `(${c.userTag})` : ''}\n\`${c.userId}\``, inline: true },
      { name: 'Moderator', value: c.automod ? 'AutoMod' : `<@${c.moderatorId}>`, inline: true },
      { name: 'Grund', value: clip(c.reason, 1024) },
    )
    .setTimestamp(c.createdAt);
  if (c.durationSec) e.addFields({ name: 'Dauer', value: formatDuration(c.durationSec), inline: true });
  if (c.expiresAt) e.addFields({ name: 'Läuft ab', value: `<t:${Math.floor(c.expiresAt.getTime() / 1000)}:R>`, inline: true });
  if (c.ruleName) e.addFields({ name: 'Regel', value: c.ruleName, inline: true });
  return e;
}

export async function sendToChannel(ctx: BotContext, channelId: string | null, payload: Parameters<import('discord.js').TextChannel['send']>[0]) {
  if (!channelId) return;
  const ch = await ctx.client.channels.fetch(channelId).catch(() => null);
  if (ch && !ch.isDMBased() && ch.isTextBased()) await ch.send(payload).catch((err) => ctx.logger.debug({ err }, 'Log-Kanal nicht beschreibbar'));
}

async function postModLog(ctx: BotContext, c: ModCase) {
  const cfg = await ctx.settings.config<ModerationConfig>(c.guildId, 'moderation');
  await sendToChannel(ctx, cfg.modLogChannelId, { embeds: [caseEmbed(c)], allowedMentions: { parse: [] } });
}

/** Benachrichtigt den Betroffenen per DM (vor Kick/Ban, damit die DM noch zugestellt werden kann). */
export async function notifyUser(ctx: BotContext, guild: Guild, user: User | GuildMember, type: CaseType, reason: string, durationSec?: number | null) {
  const cfg = await ctx.settings.config<ModerationConfig>(guild.id, 'moderation');
  if (!cfg.dmOnAction) return;
  const e = new EmbedBuilder().setColor(CASE_COLORS[type] ?? Colors.neutral)
    .setTitle(`${CASE_LABEL[type]} auf ${guild.name}`)
    .setDescription(`**Grund:** ${clip(reason || 'Kein Grund angegeben', 1500)}${durationSec ? `\n**Dauer:** ${formatDuration(durationSec)}` : ''}`);
  await user.send({ embeds: [e] }).catch(() => {});
}

export async function activeWarnCount(guildId: string, userId: string): Promise<number> {
  return prisma.modCase.count({ where: { guildId, userId, type: 'WARN', active: true } });
}

/** Verwarnt und wendet ggf. die konfigurierte Eskalationsstufe an. */
export async function warnMember(ctx: BotContext, member: GuildMember, moderatorId: string, reason: string, opts: { automod?: boolean; ruleName?: string } = {}) {
  const cfg = await ctx.settings.config<ModerationConfig>(member.guild.id, 'moderation');
  await notifyUser(ctx, member.guild, member, 'WARN', reason);
  const c = await createCase(ctx, {
    guildId: member.guild.id, type: 'WARN', user: { id: member.id, tag: member.user.tag }, moderatorId, reason,
    durationSec: cfg.warnExpiryDays > 0 ? cfg.warnExpiryDays * 86400 : null, ...opts,
  });
  const count = await activeWarnCount(member.guild.id, member.id);
  const step = escalationFor(count, cfg.escalation);
  if (step) {
    const why = `Automatische Eskalation: ${count} Verwarnungen`;
    const botId = ctx.client.user!.id;
    if (step.action === 'TIMEOUT' && member.moderatable) {
      const dur = Math.min(step.durationSec || 3600, 28 * 86400);
      await member.timeout(dur * 1000, why);
      await createCase(ctx, { guildId: member.guild.id, type: 'TIMEOUT', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason: why, durationSec: dur, automod: true });
    } else if (step.action === 'KICK' && member.kickable) {
      await notifyUser(ctx, member.guild, member, 'KICK', why);
      await member.kick(why);
      await createCase(ctx, { guildId: member.guild.id, type: 'KICK', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason: why, automod: true });
    } else if (step.action === 'BAN' && member.bannable) {
      await notifyUser(ctx, member.guild, member, 'BAN', why);
      await member.ban({ reason: why });
      await createCase(ctx, { guildId: member.guild.id, type: 'BAN', user: { id: member.id, tag: member.user.tag }, moderatorId: botId, reason: why, automod: true });
    }
  }
  return { case: c, count, escalated: step };
}

/** Aggregierte Statistiken für /modstats und das Dashboard. */
export async function moderationStats(guildId: string, days = 30) {
  const since = new Date(Date.now() - days * 86400_000);
  const [byType, byMod, recent, total] = await Promise.all([
    prisma.modCase.groupBy({ by: ['type'], where: { guildId, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.modCase.groupBy({ by: ['moderatorId'], where: { guildId, createdAt: { gte: since }, automod: false }, _count: { _all: true }, orderBy: { _count: { moderatorId: 'desc' } }, take: 10 }),
    prisma.modCase.findMany({ where: { guildId, createdAt: { gte: since } }, select: { createdAt: true, automod: true } }),
    prisma.modCase.count({ where: { guildId } }),
  ]);
  const perDay: Record<string, { manual: number; automod: number }> = {};
  for (let d = days - 1; d >= 0; d--) {
    const key = new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);
    perDay[key] = { manual: 0, automod: 0 };
  }
  for (const r of recent) {
    const key = r.createdAt.toISOString().slice(0, 10);
    if (perDay[key]) perDay[key][r.automod ? 'automod' : 'manual']++;
  }
  return {
    total,
    byType: Object.fromEntries(byType.map((b) => [b.type, b._count._all])),
    topModerators: byMod.map((m) => ({ moderatorId: m.moderatorId, count: m._count._all })),
    perDay: Object.entries(perDay).map(([date, v]) => ({ date, ...v })),
  };
}

/** Abgelaufene Tempbans aufheben und abgelaufene Verwarnungen deaktivieren. */
export async function processExpirations(ctx: BotContext) {
  const now = new Date();
  const bans = await prisma.modCase.findMany({ where: { type: 'TEMPBAN', active: true, expiresAt: { lte: now } }, take: 50 });
  for (const b of bans) {
    await prisma.modCase.update({ where: { id: b.id }, data: { active: false } });
    const guild = ctx.client.guilds.cache.get(b.guildId);
    if (!guild) continue;
    const ok = await guild.bans.remove(b.userId, `Tempban (Fall #${b.caseNumber}) abgelaufen`).then(() => true).catch(() => false);
    if (ok) await createCase(ctx, { guildId: b.guildId, type: 'UNBAN', user: { id: b.userId, tag: b.userTag }, moderatorId: ctx.client.user!.id, reason: `Tempban #${b.caseNumber} abgelaufen`, automod: true });
  }
  await prisma.modCase.updateMany({ where: { type: { in: ['WARN', 'TIMEOUT'] }, active: true, expiresAt: { lte: now } }, data: { active: false } });
}
