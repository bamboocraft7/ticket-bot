import { describe, expect, it } from 'vitest';
import { dueReminders, nextOccurrence, resolveRsvp } from '../src/modules/events/logic.js';
import { computeRoleChanges, conditionMet, emojiKey, parseComponentEmoji } from '../src/modules/roles/logic.js';
import { evaluateAll, nextRun, triggerMatches, workflowSchema } from '../src/modules/automation/engine.js';
import { buildIcs } from '../src/modules/events/render.js';

describe('Events', () => {
  it('Wiederholung hält die lokale Uhrzeit über die Zeitumstellung', () => {
    // 20.03.2026 19:00 Berlin (MEZ) → nächste Woche 27.03. 19:00 (MEZ), danach 03.04. 19:00 (MESZ)
    const start = new Date('2026-03-27T18:00:00Z');
    const next = nextOccurrence(start, 'WEEKLY', 'Europe/Berlin')!;
    expect(next.toISOString()).toBe('2026-04-03T17:00:00.000Z');
    expect(nextOccurrence(start, 'NONE', 'Europe/Berlin')).toBeNull();
    expect(nextOccurrence(new Date('2026-01-31T10:00:00Z'), 'MONTHLY', 'UTC')!.toISOString()).toBe('2026-02-28T10:00:00.000Z');
  });
  it('Warteliste bei vollem Event', () => {
    expect(resolveRsvp('GOING', 5, 5, false)).toBe('WAITLIST');
    expect(resolveRsvp('GOING', 5, 5, true)).toBe('GOING');
    expect(resolveRsvp('GOING', 4, 5, false)).toBe('GOING');
    expect(resolveRsvp('GOING', 100, null, false)).toBe('GOING');
    expect(resolveRsvp('MAYBE', 5, 5, false)).toBe('MAYBE');
  });
  it('fällige Erinnerungen', () => {
    const now = new Date('2026-01-01T12:00:00Z');
    const start = new Date('2026-01-01T12:50:00Z');
    expect(dueReminders(start, [60, 15], [], now)).toEqual([60]);
    expect(dueReminders(start, [60, 15], [60], now)).toEqual([]);
    expect(dueReminders(new Date('2026-01-01T11:00:00Z'), [60], [], now)).toEqual([]);
  });
  it('ICS-Export escaped Sonderzeichen', () => {
    const ics = buildIcs({ id: 'x', title: 'Turnier; Finale, Teil 1', description: 'Zeile1\nZeile2', startsAt: new Date('2026-01-01T12:00:00Z'), durationMinutes: 90 } as any);
    expect(ics).toContain(String.raw`SUMMARY:Turnier\; Finale\, Teil 1`);
    expect(ics).toContain('DTEND:20260101T133000Z');
  });
});

describe('Rollenmenüs', () => {
  const menu = ['r1', 'r2', 'r3'];
  it('Select setzt exakte Auswahl und entfernt Abgewähltes', () => {
    expect(computeRoleChanges(menu, ['r1', 'x'], ['r2', 'r3'], 'set', false)).toEqual({ add: ['r2', 'r3'], remove: ['r1'] });
  });
  it('Toggle fügt hinzu und entfernt', () => {
    expect(computeRoleChanges(menu, [], ['r1'], 'toggle', false)).toEqual({ add: ['r1'], remove: [] });
    expect(computeRoleChanges(menu, ['r1'], ['r1'], 'toggle', false)).toEqual({ add: [], remove: ['r1'] });
  });
  it('Exklusive Gruppen entfernen andere Rollen', () => {
    expect(computeRoleChanges(menu, ['r1'], ['r2'], 'toggle', true)).toEqual({ add: ['r2'], remove: ['r1'] });
    expect(computeRoleChanges(menu, ['r1', 'r3'], ['r2'], 'add', true)).toEqual({ add: ['r2'], remove: ['r1', 'r3'] });
  });
  it('ignoriert Rollen außerhalb des Menüs', () => {
    expect(computeRoleChanges(menu, [], ['evil'], 'set', false)).toEqual({ add: [], remove: [] });
  });
  it('Emoji-Parsing', () => {
    expect(emojiKey('<:pvp:123456789012345678>')).toBe('123456789012345678');
    expect(emojiKey('🎮')).toBe('🎮');
    expect(parseComponentEmoji('<a:dance:123456789012345678>')).toEqual({ id: '123456789012345678', name: 'dance', animated: true });
  });
  it('Bedingungen', () => {
    const f = { memberDays: 10, messages: 50, level: 3, roles: ['vip'] };
    expect(conditionMet('MEMBER_DAYS', '7', f)).toBe(true);
    expect(conditionMet('MESSAGE_COUNT', '100', f)).toBe(false);
    expect(conditionMet('LEVEL', '3', f)).toBe(true);
    expect(conditionMet('HAS_ROLE', 'vip', f)).toBe(true);
  });
});

describe('Automatisierung', () => {
  it('Trigger-Vergleich', () => {
    expect(triggerMatches('hallo', 'CONTAINS', 'Na HALLO du', false)).toBe(true);
    expect(triggerMatches('hallo', 'CONTAINS', 'Na HALLO du', true)).toBe(false);
    expect(triggerMatches('!ip', 'EXACT', '!ip ', false)).toBe(true);
    expect(triggerMatches('^server\\s?ip', 'REGEX', 'Server IP?', false)).toBe(true);
    expect(triggerMatches('(a+)+', 'REGEX', 'aaaa', false)).toBe(false);
  });
  it('Workflow-Bedingungen (UND)', () => {
    const facts = { roles: ['a'], accountAgeDays: 3, isBot: false, channelId: 'c1', content: 'Hilfe bitte', level: 4 };
    expect(evaluateAll([{ type: 'HAS_ROLE', roleId: '12345678901234567' }], facts)).toBe(false);
    expect(evaluateAll([{ type: 'ACCOUNT_AGE_DAYS_MIN', days: 7 }], facts)).toBe(false);
    expect(evaluateAll([{ type: 'MESSAGE_CONTAINS', text: 'hilfe' }, { type: 'IS_BOT', value: false }], facts)).toBe(true);
    expect(evaluateAll([], facts)).toBe(true);
  });
  it('Workflow-Schema validiert Aktionen und Regex', () => {
    expect(workflowSchema.safeParse({ name: 'x', trigger: 'MEMBER_JOIN', actions: [] }).success).toBe(false);
    expect(workflowSchema.safeParse({ name: 'x', trigger: 'MESSAGE', conditions: [{ type: 'MESSAGE_REGEX', pattern: '(a+)+' }], actions: [{ type: 'DELETE_MESSAGE' }] }).success).toBe(false);
    expect(workflowSchema.safeParse({ name: 'x', trigger: 'MEMBER_JOIN', actions: [{ type: 'ADD_ROLE', roleId: '123456789012345678' }] }).success).toBe(true);
  });
  it('nächster Intervall-Lauf holt nichts nach', () => {
    const prev = new Date('2026-01-01T00:00:00Z');
    expect(nextRun(prev, 60, new Date('2026-01-01T00:30:00Z')).toISOString()).toBe('2026-01-01T01:00:00.000Z');
    expect(nextRun(prev, 60, new Date('2026-01-01T05:10:00Z')).toISOString()).toBe('2026-01-01T06:00:00.000Z');
  });
});
