import { describe, expect, it } from 'vitest';
import { effectiveMultiplier, levelFromXp, onCooldown, progress, rollXp, totalXpForLevel, xpForLevel } from '../src/modules/leveling/xp.js';

describe('XP-Formel', () => {
  it('entspricht der MEE6-Kurve', () => {
    expect(xpForLevel(0)).toBe(100);
    expect(xpForLevel(1)).toBe(155);
    expect(totalXpForLevel(2)).toBe(255);
  });
  it('berechnet Level aus XP exakt an den Grenzen', () => {
    expect(levelFromXp(0)).toBe(0);
    expect(levelFromXp(99)).toBe(0);
    expect(levelFromXp(100)).toBe(1);
    expect(levelFromXp(254)).toBe(1);
    expect(levelFromXp(255)).toBe(2);
    for (let l = 0; l < 50; l++) expect(levelFromXp(totalXpForLevel(l))).toBe(l);
  });
  it('liefert Fortschritt innerhalb des Levels', () => {
    const p = progress(150);
    expect(p).toMatchObject({ level: 1, current: 50, needed: 155 });
    expect(p.ratio).toBeCloseTo(50 / 155);
  });
  it('würfelt im Bereich und wendet Multiplikator an', () => {
    expect(rollXp(15, 25, 1, () => 0)).toBe(15);
    expect(rollXp(15, 25, 1, () => 0.9999)).toBe(25);
    expect(rollXp(25, 15, 2, () => 0)).toBe(30);
  });
  it('erkennt Cooldown', () => {
    const now = new Date('2026-01-01T12:00:00Z');
    expect(onCooldown(null, 60, now)).toBe(false);
    expect(onCooldown(new Date('2026-01-01T11:59:30Z'), 60, now)).toBe(true);
    expect(onCooldown(new Date('2026-01-01T11:58:59Z'), 60, now)).toBe(false);
  });
  it('nimmt den höchsten Rollen-Boost', () => {
    expect(effectiveMultiplier(['a', 'b'], [{ roleId: 'a', multiplier: 1.5 }, { roleId: 'b', multiplier: 2 }, { roleId: 'c', multiplier: 5 }])).toBe(2);
    expect(effectiveMultiplier([], [{ roleId: 'a', multiplier: 3 }])).toBe(1);
  });
});
