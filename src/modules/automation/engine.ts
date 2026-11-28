/**
 * Wenn-Dann-Automatisierungen (rein & testbar).
 * Ein Workflow besteht aus einem Auslöser, Bedingungen (UND-verknüpft) und Aktionen.
 */
import { z } from 'zod';
import { isSafeRegex } from '../moderation/automod.js';

const snowflake = z.string().regex(/^\d{17,20}$/);

export const WORKFLOW_TRIGGERS = ['MEMBER_JOIN', 'MEMBER_LEAVE', 'MESSAGE', 'LEVEL_UP', 'REACTION_ADD'] as const;
export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

export const conditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('HAS_ROLE'), roleId: snowflake }),
  z.object({ type: z.literal('NOT_HAS_ROLE'), roleId: snowflake }),
  z.object({ type: z.literal('IN_CHANNEL'), channelIds: z.array(snowflake).min(1).max(50) }),
  z.object({ type: z.literal('ACCOUNT_AGE_DAYS_MIN'), days: z.number().int().min(0).max(10000) }),
  z.object({ type: z.literal('MESSAGE_CONTAINS'), text: z.string().min(1).max(200) }),
  z.object({ type: z.literal('MESSAGE_REGEX'), pattern: z.string().min(1).max(200).refine(isSafeRegex, 'Unsichere oder ungültige Regex') }),
  z.object({ type: z.literal('LEVEL_AT_LEAST'), level: z.number().int().min(0).max(10000) }),
  z.object({ type: z.literal('EMOJI_IS'), emoji: z.string().min(1).max(64) }),
  z.object({ type: z.literal('IS_BOT'), value: z.boolean() }),
]);

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('SEND_MESSAGE'), channelId: snowflake.nullable(), content: z.string().min(1).max(2000), embed: z.boolean().default(false) }),
  z.object({ type: z.literal('SEND_DM'), content: z.string().min(1).max(2000) }),
  z.object({ type: z.literal('ADD_ROLE'), roleId: snowflake }),
  z.object({ type: z.literal('REMOVE_ROLE'), roleId: snowflake }),
  z.object({ type: z.literal('REACT'), emoji: z.string().min(1).max(64) }),
  z.object({ type: z.literal('DELETE_MESSAGE') }),
]);

export type WorkflowCondition = z.infer<typeof conditionSchema>;
export type WorkflowAction = z.infer<typeof actionSchema>;

export const workflowSchema = z.object({
  name: z.string().min(1).max(80),
  trigger: z.enum(WORKFLOW_TRIGGERS),
  conditions: z.array(conditionSchema).max(10).default([]),
  actions: z.array(actionSchema).min(1).max(10),
  enabled: z.boolean().default(true),
});

export interface WorkflowFacts {
  roles: string[];
  channelId?: string | null;
  accountAgeDays: number;
  content?: string | null;
  level?: number | null;
  emoji?: string | null;
  isBot: boolean;
}

export function evaluateCondition(c: WorkflowCondition, f: WorkflowFacts): boolean {
  switch (c.type) {
    case 'HAS_ROLE': return f.roles.includes(c.roleId);
    case 'NOT_HAS_ROLE': return !f.roles.includes(c.roleId);
    case 'IN_CHANNEL': return !!f.channelId && c.channelIds.includes(f.channelId);
    case 'ACCOUNT_AGE_DAYS_MIN': return f.accountAgeDays >= c.days;
    case 'MESSAGE_CONTAINS': return !!f.content && f.content.toLowerCase().includes(c.text.toLowerCase());
    case 'MESSAGE_REGEX': return !!f.content && isSafeRegex(c.pattern) && new RegExp(c.pattern, 'i').test(f.content.slice(0, 4000));
    case 'LEVEL_AT_LEAST': return (f.level ?? 0) >= c.level;
    case 'EMOJI_IS': return !!f.emoji && f.emoji === c.emoji;
    case 'IS_BOT': return f.isBot === c.value;
    default: return false;
  }
}

export function evaluateAll(conditions: WorkflowCondition[], f: WorkflowFacts): boolean {
  return conditions.every((c) => evaluateCondition(c, f));
}

/** Trigger-Abgleich für Auto-Responder. */
export function triggerMatches(pattern: string, matchType: 'EXACT' | 'CONTAINS' | 'STARTS_WITH' | 'ENDS_WITH' | 'REGEX', content: string, caseSensitive: boolean): boolean {
  const c = caseSensitive ? content : content.toLowerCase();
  const p = caseSensitive ? pattern : pattern.toLowerCase();
  switch (matchType) {
    case 'EXACT': return c.trim() === p.trim();
    case 'CONTAINS': return c.includes(p);
    case 'STARTS_WITH': return c.startsWith(p);
    case 'ENDS_WITH': return c.endsWith(p);
    case 'REGEX': return isSafeRegex(pattern) && new RegExp(pattern, caseSensitive ? '' : 'i').test(content.slice(0, 4000));
    default: return false;
  }
}

/** Nächster Lauf einer Intervall-Nachricht (holt verpasste Läufe nicht nach). */
export function nextRun(previous: Date, intervalMinutes: number, now: Date = new Date()): Date {
  const step = intervalMinutes * 60_000;
  let t = previous.getTime() + step;
  if (t <= now.getTime()) t = now.getTime() + step - ((now.getTime() - previous.getTime()) % step);
  return new Date(t);
}
