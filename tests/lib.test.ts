import { describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { formatDuration, parseDuration } from '../src/lib/duration.js';
import { neutralizeMassMentions, renderTemplate } from '../src/lib/template.js';
import { isValidTimezone, parseDateTime } from '../src/lib/time.js';
import { decrypt, encrypt, safeEqual } from '../src/lib/crypto.js';
import { checkHierarchy } from '../src/lib/permissions.js';
import { guildIdOf } from '../src/core/moduleManager.js';

describe('Dauer', () => {
  it('parst Kombinationen', () => {
    expect(parseDuration('10m')).toBe(600);
    expect(parseDuration('1h30m')).toBe(5400);
    expect(parseDuration('2d')).toBe(172800);
    expect(parseDuration('15')).toBe(900);
    expect(parseDuration('abc')).toBeNull();
    expect(parseDuration('10x')).toBeNull();
    expect(formatDuration(90061)).toBe('1d 1h 1m 1s');
  });
});

describe('Vorlagen', () => {
  it('ersetzt bekannte Platzhalter und lässt unbekannte stehen', () => {
    expect(renderTemplate('Hi {user}, Level {level} {unknown}', { user: '<@1>', level: 5 })).toBe('Hi <@1>, Level 5 {unknown}');
  });
  it('entschärft Massen-Erwähnungen', () => {
    expect(neutralizeMassMentions('@everyone @here')).not.toMatch(/@everyone|@here/);
  });
});

describe('Zeit & Zeitzonen', () => {
  const now = DateTime.fromISO('2026-11-27T10:00:00', { zone: 'Europe/Berlin' });
  it('parst deutsche Formate in der Zeitzone', () => {
    const d = parseDateTime('24.12.2026 18:30', 'Europe/Berlin', now)!;
    expect(d.toUTC().toISO()).toBe('2026-12-24T17:30:00.000Z');
    const ny = parseDateTime('24.12.2026 18:30', 'America/New_York', now)!;
    expect(ny.toUTC().hour).toBe(23);
  });
  it('versteht relative Angaben', () => {
    const d = parseDateTime('morgen 20:00', 'Europe/Berlin', now)!;
    expect(d.toFormat('yyyy-MM-dd HH:mm')).toBe('2026-11-28 20:00');
  });
  it('Kurzformen ohne Jahr springen ins nächste Jahr, wenn vergangen', () => {
    expect(parseDateTime('01.02. 12:00', 'Europe/Berlin', now)!.year).toBe(2027);
  });
  it('validiert Zeitzonen', () => {
    expect(isValidTimezone('Europe/Berlin')).toBe(true);
    expect(isValidTimezone('Mars/Olympus')).toBe(false);
    expect(parseDateTime('irgendwann', 'Europe/Berlin', now)).toBeNull();
  });
});

describe('Verschlüsselung', () => {
  const key = 'a'.repeat(64);
  it('verschlüsselt reversibel mit zufälligem IV', () => {
    const a = encrypt('geheim', key);
    expect(a).not.toBe(encrypt('geheim', key));
    expect(decrypt(a, key)).toBe('geheim');
  });
  it('erkennt Manipulation', () => {
    const parts = encrypt('geheim', key).split('.');
    parts[2] = Buffer.from('x').toString('base64url');
    expect(() => decrypt(parts.join('.'), key)).toThrow();
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});

describe('Rollen-Hierarchie', () => {
  const base = { isOwner: false, moderatorTop: 10, targetTop: 5, botTop: 20, targetIsOwner: false, sameUser: false };
  it('erlaubt Moderation niedrigerer Rollen', () => expect(checkHierarchy(base)).toBeNull());
  it('verbietet gleich hohe/höhere Rollen', () => expect(checkHierarchy({ ...base, targetTop: 10 })).toMatch(/höhere Rolle als du/));
  it('Bot-Hierarchie', () => expect(checkHierarchy({ ...base, isOwner: true, targetTop: 25 })).toMatch(/als ich/));
  it('kein Selbst-Moderieren / Eigentümer', () => {
    expect(checkHierarchy({ ...base, sameUser: true })).toBeTruthy();
    expect(checkHierarchy({ ...base, targetIsOwner: true })).toBeTruthy();
  });
});

describe('guildIdOf', () => {
  it('findet Guild-IDs in Event-Argumenten', () => {
    expect(guildIdOf({ guildId: '1' })).toBe('1');
    expect(guildIdOf({ guild: { id: '2' } })).toBe('2');
    expect(guildIdOf({ message: { guildId: '3' } })).toBe('3');
    expect(guildIdOf(null)).toBeNull();
    expect(guildIdOf(new Map())).toBeNull();
  });
});
