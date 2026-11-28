/**
 * AutoMod-Erkennung – reine Funktionen ohne Discord-Abhängigkeit (vollständig unit-getestet).
 */

export type DetectorType =
  | 'SPAM' | 'FLOOD' | 'LINKS' | 'INVITES' | 'BADWORDS' | 'CAPS' | 'MENTIONS' | 'EMOJIS' | 'ZALGO' | 'CUSTOM_REGEX' | 'KEYWORDS';

export interface MessageInput {
  content: string;
  authorId: string;
  channelId: string;
  mentionCount: number;     // Benutzer- + Rollen-Erwähnungen
  mentionsEveryone: boolean;
  timestamp: number;
}

export interface DetectionResult { hit: boolean; reason?: string }

const NO: DetectionResult = { hit: false };

// ───────── Hilfsfunktionen ─────────

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i', '8': 'b' };

/** Normalisiert Text gegen Umgehungen (Leetspeak, Akzente, Zeichenwiederholung, Trenner). */
export function normalizeForFilter(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[0134578@$!]/g, (c) => LEET[c] ?? c)
    .replace(/(.)\1{2,}/g, '$1$1');
}

const URL_RE = /\bhttps?:\/\/([^\s/$.?#][^\s/]*)[^\s]*/gi;
const BARE_DOMAIN_RE = /\b((?:[a-z0-9-]+\.)+(?:com|net|org|de|io|gg|xyz|ru|ly|me|tv|co|info|app|dev|link|site|online|shop|club|top))\b/gi;
const INVITE_RE = /(?:discord(?:app)?\.com\/invite|discord\.gg|dsc\.gg|discord\.me|discord\.io)\/([a-z0-9-]+)/gi;
const CUSTOM_EMOJI_RE = /<a?:\w{2,32}:\d{17,20}>/g;
const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}/gu;
const ZALGO_RE = /[̀-ͯ҉᷀-᷿⃐-⃿︠-︯]/g;

export function extractDomains(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(URL_RE)) out.add(m[1]!.toLowerCase().replace(/^www\./, '').replace(/:\d+$/, ''));
  for (const m of text.matchAll(BARE_DOMAIN_RE)) out.add(m[1]!.toLowerCase().replace(/^www\./, ''));
  return [...out];
}

export function domainAllowed(domain: string, allowed: string[]): boolean {
  return allowed.some((a) => {
    const d = a.toLowerCase().replace(/^\*\./, '');
    return domain === d || domain.endsWith(`.${d}`);
  });
}

/** Grobe ReDoS-Prüfung für benutzerdefinierte Regex-Regeln. */
export function isSafeRegex(pattern: string): boolean {
  if (pattern.length > 200) return false;
  if (/\\\d/.test(pattern)) return false;                     // Rückverweise
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;  // verschachtelte Quantoren (a+)+
  if (/\(\?<?[=!]/.test(pattern)) return false;                // Lookarounds
  try { new RegExp(pattern); } catch { return false; }
  return true;
}

// ───────── Detektoren ─────────

export function detectLinks(msg: MessageInput, cfg: { allowedDomains?: string[] }): DetectionResult {
  const allowed = [...(cfg.allowedDomains ?? []), 'discord.com', 'discord.gg', 'tenor.com', 'giphy.com', 'discordapp.com', 'discordapp.net'];
  const bad = extractDomains(msg.content).filter((d) => !domainAllowed(d, allowed));
  return bad.length ? { hit: true, reason: `Nicht erlaubter Link (${bad[0]})` } : NO;
}

export function detectInvites(msg: MessageInput, cfg: { allowedCodes?: string[] }): DetectionResult {
  const allowed = new Set((cfg.allowedCodes ?? []).map((c) => c.toLowerCase()));
  for (const m of msg.content.matchAll(INVITE_RE)) {
    if (!allowed.has(m[1]!.toLowerCase())) return { hit: true, reason: 'Discord-Einladungslink' };
  }
  return NO;
}

export function detectWords(msg: MessageInput, cfg: { words?: string[]; wholeWord?: boolean }): DetectionResult {
  const words = (cfg.words ?? []).map((w) => normalizeForFilter(w.trim())).filter(Boolean);
  if (!words.length) return NO;
  const norm = normalizeForFilter(msg.content);
  const compact = norm.replace(/[\s._\-*|]+/g, '');
  for (const w of words) {
    const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = cfg.wholeWord === false ? new RegExp(esc, 'i') : new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'iu');
    if (re.test(norm) || (w.length >= 4 && compact.includes(w))) return { hit: true, reason: 'Unerwünschter Inhalt' };
  }
  return NO;
}

export function detectCaps(msg: MessageInput, cfg: { minLength?: number; maxPercent?: number }): DetectionResult {
  const letters = msg.content.replace(CUSTOM_EMOJI_RE, '').replace(/[^\p{L}]/gu, '');
  if (letters.length < (cfg.minLength ?? 10)) return NO;
  const upper = letters.replace(/[^\p{Lu}]/gu, '').length;
  const pct = (upper / letters.length) * 100;
  return pct > (cfg.maxPercent ?? 70) ? { hit: true, reason: `Zu viele Großbuchstaben (${Math.round(pct)} %)` } : NO;
}

export function detectMentions(msg: MessageInput, cfg: { max?: number; blockEveryone?: boolean }): DetectionResult {
  if (cfg.blockEveryone && msg.mentionsEveryone) return { hit: true, reason: '@everyone/@here-Erwähnung' };
  return msg.mentionCount > (cfg.max ?? 5) ? { hit: true, reason: `Massen-Erwähnung (${msg.mentionCount})` } : NO;
}

export function detectEmojis(msg: MessageInput, cfg: { max?: number }): DetectionResult {
  const count = (msg.content.match(CUSTOM_EMOJI_RE)?.length ?? 0) + (msg.content.match(UNICODE_EMOJI_RE)?.length ?? 0);
  return count > (cfg.max ?? 10) ? { hit: true, reason: `Emoji-Spam (${count})` } : NO;
}

export function detectZalgo(msg: MessageInput, cfg: { maxRatio?: number }): DetectionResult {
  const marks = msg.content.match(ZALGO_RE)?.length ?? 0;
  if (marks < 10) return NO;
  return marks / Math.max(1, msg.content.length) > (cfg.maxRatio ?? 0.3) ? { hit: true, reason: 'Zalgo-Text' } : NO;
}

export function detectRegex(msg: MessageInput, cfg: { pattern?: string; flags?: string }): DetectionResult {
  if (!cfg.pattern || !isSafeRegex(cfg.pattern)) return NO;
  const flags = (cfg.flags ?? 'i').replace(/[^imsu]/g, '');
  return new RegExp(cfg.pattern, flags).test(msg.content.slice(0, 4000)) ? { hit: true, reason: 'Benutzerdefinierte Regel' } : NO;
}

/** Zeilen-/Zeichen-Flood innerhalb einer Nachricht */
export function detectFloodContent(msg: MessageInput, cfg: { maxLines?: number; maxRepeatedChars?: number }): DetectionResult {
  const lines = msg.content.split('\n').length;
  if (lines > (cfg.maxLines ?? 15)) return { hit: true, reason: `Zu viele Zeilen (${lines})` };
  const rep = cfg.maxRepeatedChars ?? 15;
  if (new RegExp(`(.)\\1{${rep},}`, 'u').test(msg.content)) return { hit: true, reason: 'Zeichen-Flood' };
  return NO;
}

/**
 * Verlaufbasierte Erkennung (Nachrichten-Rate, identische Nachrichten).
 * Hält pro Server+Benutzer ein Zeitfenster im Speicher.
 */
export class SpamTracker {
  private history = new Map<string, { t: number; c: string }[]>();
  constructor(private windowMs = 30_000) {}

  record(guildId: string, msg: MessageInput) {
    const k = `${guildId}:${msg.authorId}`;
    const list = (this.history.get(k) ?? []).filter((e) => msg.timestamp - e.t < this.windowMs);
    list.push({ t: msg.timestamp, c: msg.content.trim().toLowerCase() });
    this.history.set(k, list.slice(-50));
    return list;
  }

  rate(guildId: string, msg: MessageInput, maxMessages: number, perSeconds: number): DetectionResult {
    const list = this.history.get(`${guildId}:${msg.authorId}`) ?? [];
    const n = list.filter((e) => msg.timestamp - e.t <= perSeconds * 1000).length;
    return n > maxMessages ? { hit: true, reason: `Spam (${n} Nachrichten in ${perSeconds}s)` } : NO;
  }

  duplicates(guildId: string, msg: MessageInput, maxDuplicates: number): DetectionResult {
    const list = this.history.get(`${guildId}:${msg.authorId}`) ?? [];
    const c = msg.content.trim().toLowerCase();
    if (!c) return NO;
    const n = list.filter((e) => e.c === c).length;
    return n > maxDuplicates ? { hit: true, reason: `Wiederholte Nachricht (${n}×)` } : NO;
  }

  clear(guildId: string, userId: string) { this.history.delete(`${guildId}:${userId}`); }

  /** Speicher aufräumen */
  sweep(now = Date.now()) {
    for (const [k, list] of this.history) {
      if (!list.length || now - list[list.length - 1]!.t > this.windowMs) this.history.delete(k);
    }
  }
}

export function runDetector(
  type: DetectorType, msg: MessageInput, cfg: Record<string, any>, tracker: SpamTracker, guildId: string,
): DetectionResult {
  switch (type) {
    case 'SPAM': return tracker.rate(guildId, msg, cfg.maxMessages ?? 5, cfg.perSeconds ?? 5);
    case 'FLOOD': {
      const d = tracker.duplicates(guildId, msg, cfg.maxDuplicates ?? 3);
      return d.hit ? d : detectFloodContent(msg, cfg);
    }
    case 'LINKS': return detectLinks(msg, cfg);
    case 'INVITES': return detectInvites(msg, cfg);
    case 'BADWORDS':
    case 'KEYWORDS': return detectWords(msg, cfg);
    case 'CAPS': return detectCaps(msg, cfg);
    case 'MENTIONS': return detectMentions(msg, cfg);
    case 'EMOJIS': return detectEmojis(msg, cfg);
    case 'ZALGO': return detectZalgo(msg, cfg);
    case 'CUSTOM_REGEX': return detectRegex(msg, cfg);
    default: return NO;
  }
}

/** Raid-Erkennung: zu viele Beitritte in kurzer Zeit. */
export class JoinTracker {
  private joins = new Map<string, number[]>();
  record(guildId: string, now = Date.now(), windowSeconds = 10): number {
    const list = (this.joins.get(guildId) ?? []).filter((t) => now - t < windowSeconds * 1000);
    list.push(now);
    this.joins.set(guildId, list);
    return list.length;
  }
}

/** Default-Wortliste (bewusst knapp – Server erweitern sie im Dashboard). */
export const DEFAULT_BADWORDS = ['hurensohn', 'wichser', 'fotze', 'missgeburt', 'nigger', 'nigga', 'faggot', 'retard', 'kys'];

/** Eskalation: welche Stufe greift bei N aktiven Verwarnungen? */
export function escalationFor<T extends { warns: number }>(warnCount: number, steps: T[]): T | null {
  const sorted = [...steps].sort((a, b) => b.warns - a.warns);
  return sorted.find((s) => s.warns === warnCount) ?? null;
}
