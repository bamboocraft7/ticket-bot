import { describe, expect, it } from 'vitest';
import {
  JoinTracker, SpamTracker, detectCaps, detectEmojis, detectInvites, detectLinks, detectMentions, detectRegex, detectWords,
  detectZalgo, escalationFor, extractDomains, isSafeRegex, normalizeForFilter, runDetector, type MessageInput,
} from '../src/modules/moderation/automod.js';

const msg = (content: string, extra: Partial<MessageInput> = {}): MessageInput => ({
  content, authorId: 'u1', channelId: 'c1', mentionCount: 0, mentionsEveryone: false, timestamp: Date.now(), ...extra,
});

describe('AutoMod-Detektoren', () => {
  it('Links mit Whitelist', () => {
    expect(extractDomains('schau https://www.Example.com/x und evil.ru')).toEqual(['example.com', 'evil.ru']);
    expect(detectLinks(msg('https://youtube.com/watch'), { allowedDomains: ['youtube.com'] }).hit).toBe(false);
    expect(detectLinks(msg('https://m.youtube.com/watch'), { allowedDomains: ['youtube.com'] }).hit).toBe(false);
    expect(detectLinks(msg('gratis nitro auf free-nitro.xyz'), {}).hit).toBe(true);
    expect(detectLinks(msg('https://tenor.com/view/x'), {}).hit).toBe(false);
  });
  it('Einladungen', () => {
    expect(detectInvites(msg('komm auf discord.gg/abc123'), {}).hit).toBe(true);
    expect(detectInvites(msg('https://discord.com/invite/ourserver'), { allowedCodes: ['ourserver'] }).hit).toBe(false);
  });
  it('Wortfilter gegen Umgehung', () => {
    const cfg = { words: ['idiot'] };
    expect(detectWords(msg('Du IDIOT'), cfg).hit).toBe(true);
    expect(detectWords(msg('du 1d10t'), cfg).hit).toBe(true);
    expect(detectWords(msg('du i.d.i.o.t'), cfg).hit).toBe(true);
    expect(detectWords(msg('idiotensicher'), cfg).hit).toBe(true); // Kompakt-Treffer ab 4 Zeichen
    expect(detectWords(msg('alles gut'), cfg).hit).toBe(false);
    expect(normalizeForFilter('Hääällooo')).toBe('haalloo');
  });
  it('Caps, Mentions, Emojis, Zalgo', () => {
    expect(detectCaps(msg('DAS IST EIN TEST MIT CAPS'), { minLength: 10, maxPercent: 70 }).hit).toBe(true);
    expect(detectCaps(msg('OK'), {}).hit).toBe(false);
    expect(detectMentions(msg('x', { mentionCount: 8 }), { max: 5 }).hit).toBe(true);
    expect(detectMentions(msg('x', { mentionsEveryone: true }), { blockEveryone: true }).hit).toBe(true);
    expect(detectEmojis(msg('😀😀😀😀😀😀'), { max: 5 }).hit).toBe(true);
    expect(detectZalgo(msg('h̷̢̛͔e̸̡͠l̴̰͝l̵̢͝o̷̧̕ ẁ̴̢o̷̭̓r̸̫̾l̵̘̓d̴̺̄'), {}).hit).toBe(true);
  });
  it('Regex-Sicherheit', () => {
    expect(isSafeRegex('(a+)+$')).toBe(false);
    expect(isSafeRegex('(\\w)\\1')).toBe(false);
    expect(isSafeRegex('[')).toBe(false);
    expect(isSafeRegex('free\\s*nitro')).toBe(true);
    expect(detectRegex(msg('FREE   Nitro hier'), { pattern: 'free\\s*nitro' }).hit).toBe(true);
    expect(detectRegex(msg('aaaa'), { pattern: '(a+)+$' }).hit).toBe(false);
  });
  it('Spam- und Flood-Erkennung über Verlauf', () => {
    const t = new SpamTracker();
    const now = 1_000_000;
    let res;
    for (let i = 0; i < 6; i++) {
      const m = msg(`nachricht ${i}`, { timestamp: now + i * 200 });
      t.record('g', m);
      res = runDetector('SPAM', m, { maxMessages: 5, perSeconds: 5 }, t, 'g');
    }
    expect(res!.hit).toBe(true);
    const t2 = new SpamTracker();
    for (let i = 0; i < 4; i++) {
      const m = msg('gleich', { timestamp: now + i * 1000 });
      t2.record('g', m);
      res = runDetector('FLOOD', m, { maxDuplicates: 3 }, t2, 'g');
    }
    expect(res!.hit).toBe(true);
    expect(runDetector('FLOOD', msg('a\n'.repeat(30)), { maxLines: 15 }, new SpamTracker(), 'g').hit).toBe(true);
  });
  it('Raid-Erkennung zählt im Zeitfenster', () => {
    const j = new JoinTracker();
    expect(j.record('g', 0, 10)).toBe(1);
    expect(j.record('g', 5000, 10)).toBe(2);
    expect(j.record('g', 16000, 10)).toBe(1);
  });
  it('Eskalationsstufen greifen bei exakter Anzahl', () => {
    const steps = [{ warns: 3, action: 'TIMEOUT' }, { warns: 5, action: 'KICK' }];
    expect(escalationFor(2, steps)).toBeNull();
    expect(escalationFor(3, steps)?.action).toBe('TIMEOUT');
    expect(escalationFor(5, steps)?.action).toBe('KICK');
    expect(escalationFor(6, steps)).toBeNull();
  });
});
