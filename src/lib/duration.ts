/** Parst Dauerangaben wie "10m", "1h30m", "2d", "1w" → Sekunden. Gibt null bei ungültiger Eingabe zurück. */
const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

export function parseDuration(input: string): number | null {
  const str = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!str) return null;
  if (/^\d+$/.test(str)) return Number(str) * 60; // reine Zahl = Minuten
  const re = /(\d+)([smhdw])/g;
  let total = 0;
  let consumed = 0;
  for (const m of str.matchAll(re)) {
    total += Number(m[1]) * UNITS[m[2]!]!;
    consumed += m[0].length;
  }
  if (consumed !== str.length || total <= 0) return null;
  return total;
}

export function formatDuration(seconds: number): string {
  if (seconds <= 0) return '0s';
  const parts: string[] = [];
  const units: [string, number][] = [['w', 604800], ['d', 86400], ['h', 3600], ['m', 60], ['s', 1]];
  let rest = seconds;
  for (const [u, v] of units) {
    const n = Math.floor(rest / v);
    if (n > 0) { parts.push(`${n}${u}`); rest -= n * v; }
  }
  return parts.join(' ');
}
