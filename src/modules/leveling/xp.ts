/**
 * XP-Formel (MEE6-kompatibel): XP für Level n → n+1 = 5n² + 50n + 100.
 * Alle Funktionen sind rein und deterministisch (Unit-Tests).
 */
export function xpForLevel(level: number): number {
  return 5 * level * level + 50 * level + 100;
}

export function totalXpForLevel(level: number): number {
  let total = 0;
  for (let l = 0; l < level; l++) total += xpForLevel(l);
  return total;
}

export function levelFromXp(xp: number): number {
  let level = 0;
  let remaining = xp;
  while (remaining >= xpForLevel(level)) {
    remaining -= xpForLevel(level);
    level++;
    if (level > 10_000) break;
  }
  return level;
}

export function progress(xp: number) {
  const level = levelFromXp(xp);
  const base = totalXpForLevel(level);
  const needed = xpForLevel(level);
  const current = xp - base;
  return { level, current, needed, ratio: needed ? current / needed : 0 };
}

/** Zufällige XP im Bereich [min, max] mit Multiplikator. */
export function rollXp(min: number, max: number, multiplier = 1, rand: () => number = Math.random): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.round((lo + Math.floor(rand() * (hi - lo + 1))) * multiplier);
}

/** Cooldown-Prüfung gegen XP-Farming. */
export function onCooldown(lastXpAt: Date | null | undefined, cooldownSeconds: number, now: Date = new Date()): boolean {
  if (!lastXpAt) return false;
  return now.getTime() - lastXpAt.getTime() < cooldownSeconds * 1000;
}

/** Höchster Multiplikator aus allen Rollen-Boni eines Mitglieds. */
export function effectiveMultiplier(memberRoleIds: string[], boosts: { roleId: string; multiplier: number }[]): number {
  let m = 1;
  for (const b of boosts) if (memberRoleIds.includes(b.roleId)) m = Math.max(m, b.multiplier);
  return m;
}
