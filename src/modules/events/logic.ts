import { DateTime } from 'luxon';

export type RecurrenceKind = 'NONE' | 'DAILY' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
export type Rsvp = 'GOING' | 'MAYBE' | 'DECLINED' | 'WAITLIST';

/**
 * Nächster Termin einer Serie. Rechnet in der Zeitzone des Events, damit die
 * lokale Uhrzeit auch über Sommer-/Winterzeit-Wechsel gleich bleibt.
 */
export function nextOccurrence(start: Date, recurrence: RecurrenceKind, timezone: string): Date | null {
  const dt = DateTime.fromJSDate(start).setZone(timezone);
  switch (recurrence) {
    case 'DAILY': return dt.plus({ days: 1 }).toJSDate();
    case 'WEEKLY': return dt.plus({ weeks: 1 }).toJSDate();
    case 'BIWEEKLY': return dt.plus({ weeks: 2 }).toJSDate();
    case 'MONTHLY': return dt.plus({ months: 1 }).toJSDate();
    default: return null;
  }
}

/**
 * Bestimmt den tatsächlichen Status bei einer Zusage:
 * ist das Event voll, landet der Teilnehmer auf der Warteliste.
 */
export function resolveRsvp(requested: Rsvp, goingCount: number, max: number | null, alreadyGoing: boolean): Rsvp {
  if (requested !== 'GOING') return requested;
  if (alreadyGoing) return 'GOING';
  if (max !== null && max > 0 && goingCount >= max) return 'WAITLIST';
  return 'GOING';
}

/** Welche Erinnerungen (Minuten vor Start) sind jetzt fällig und noch nicht gesendet? */
export function dueReminders(startsAt: Date, remindMinutes: number[], sent: number[], now: Date = new Date()): number[] {
  const diffMin = (startsAt.getTime() - now.getTime()) / 60_000;
  if (diffMin < 0) return [];
  return remindMinutes.filter((m) => !sent.includes(m) && diffMin <= m);
}

export const RECURRENCE_LABEL: Record<RecurrenceKind, string> = {
  NONE: 'Einmalig',
  DAILY: 'Täglich',
  WEEKLY: 'Wöchentlich',
  BIWEEKLY: 'Alle 2 Wochen',
  MONTHLY: 'Monatlich',
};
