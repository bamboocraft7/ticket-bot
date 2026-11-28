import { DateTime } from 'luxon';

/** Prüft, ob eine IANA-Zeitzone gültig ist (z. B. "Europe/Berlin"). */
export function isValidTimezone(tz: string): boolean {
  return DateTime.now().setZone(tz).isValid;
}

/**
 * Parst Datum + Uhrzeit in einer Zeitzone.
 * Akzeptiert "2026-12-24 18:30", "24.12.2026 18:30", "24.12. 18:30", "morgen 20:00", "heute 19:00".
 */
export function parseDateTime(input: string, timezone: string, now: DateTime = DateTime.now()): DateTime | null {
  const s = input.trim().toLowerCase();
  const base = now.setZone(timezone);
  const rel = s.match(/^(heute|morgen|übermorgen|today|tomorrow)\s+(\d{1,2})[:.](\d{2})$/);
  if (rel) {
    const add = rel[1] === 'morgen' || rel[1] === 'tomorrow' ? 1 : rel[1] === 'übermorgen' ? 2 : 0;
    const dt = base.plus({ days: add }).set({ hour: Number(rel[2]), minute: Number(rel[3]), second: 0, millisecond: 0 });
    return dt.isValid ? dt : null;
  }
  const formats = ['yyyy-MM-dd HH:mm', "yyyy-MM-dd'T'HH:mm", 'dd.MM.yyyy HH:mm', 'd.M.yyyy HH:mm', 'd.M.yyyy H:mm', 'dd.MM.yy HH:mm'];
  for (const f of formats) {
    const dt = DateTime.fromFormat(input.trim(), f, { zone: timezone });
    if (dt.isValid) return dt;
  }
  const short = s.match(/^(\d{1,2})\.(\d{1,2})\.?\s+(\d{1,2})[:.](\d{2})$/);
  if (short) {
    let dt = base.set({ day: Number(short[1]), month: Number(short[2]), hour: Number(short[3]), minute: Number(short[4]), second: 0, millisecond: 0 });
    if (!dt.isValid) return null;
    if (dt < base) dt = dt.plus({ years: 1 });
    return dt;
  }
  const iso = DateTime.fromISO(input.trim(), { zone: timezone });
  return iso.isValid ? iso : null;
}

/** Discord-Zeitstempel – wird beim Betrachter automatisch in dessen lokale Zeit umgerechnet. */
export function discordTimestamp(date: Date, style: 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R' = 'F'): string {
  return `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
}
