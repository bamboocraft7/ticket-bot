import { describe, expect, it } from 'vitest';
import { compareEntries, eloDelta, expectedScore, isBetterScore, teamEloDeltas } from '../src/modules/scoreboards/elo.js';
import { advance, generateBracket, nextPowerOfTwo, roundName, seedOrder } from '../src/modules/scoreboards/bracket.js';

describe('ELO', () => {
  it('Erwartungswert ist symmetrisch', () => {
    expect(expectedScore(1000, 1000)).toBeCloseTo(0.5);
    expect(expectedScore(1200, 1000) + expectedScore(1000, 1200)).toBeCloseTo(1);
  });
  it('Sieg gegen Gleichstarken bringt K/2', () => {
    expect(eloDelta(1000, 1000, 1, 32)).toBe(16);
    expect(eloDelta(1000, 1000, 0, 32)).toBe(-16);
  });
  it('Außenseiter-Sieg bringt mehr', () => {
    expect(eloDelta(1000, 1400, 1)).toBeGreaterThan(eloDelta(1400, 1000, 1));
  });
  it('Team-ELO ist nullsummig bei 2 Teams', () => {
    const d = teamEloDeltas(new Map([[0, [1000, 1100]], [1, [1050, 1050]]]), 0, 32);
    expect(d.get(0)! + d.get(1)!).toBe(0);
    expect(d.get(0)).toBe(16);
  });
  it('Unentschieden zwischen Gleichen ändert nichts', () => {
    const d = teamEloDeltas(new Map([[0, [1000]], [1, [1000]]]), null);
    expect(d.get(0)).toBe(0);
  });
  it('sortiert nach Typ', () => {
    const e = (o: object) => ({ points: 0, rating: 1000, highscore: null as number | null, wins: 0, ...o });
    expect([e({ rating: 900 }), e({ rating: 1100 })].sort(compareEntries('ELO', false))[0]!.rating).toBe(1100);
    expect([e({ highscore: 30 }), e({ highscore: 10 })].sort(compareEntries('HIGHSCORE', true))[0]!.highscore).toBe(10);
    expect([e({ highscore: null }), e({ highscore: 5 })].sort(compareEntries('HIGHSCORE', false))[0]!.highscore).toBe(5);
    expect(isBetterScore(5, 10, true)).toBe(true);
    expect(isBetterScore(5, null, false)).toBe(true);
  });
});

describe('Turnierbaum', () => {
  it('Seed-Reihenfolge', () => {
    expect(seedOrder(4)).toEqual([1, 4, 2, 3]);
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(nextPowerOfTwo(5)).toBe(8);
  });
  it('vergibt Freilose an Top-Seeds und reicht sie weiter', () => {
    const m = generateBracket(['a', 'b', 'c', 'd', 'e']);
    expect(m.filter((x) => x.round === 1)).toHaveLength(4);
    const r1 = m.filter((x) => x.round === 1);
    expect(r1[0]).toMatchObject({ player1Id: 'a', player2Id: null, winnerId: 'a' });
    const r2 = m.filter((x) => x.round === 2);
    expect(r2[0]!.player1Id).toBe('a');
  });
  it('spielt ein Turnier bis zum Finale durch', () => {
    const m = generateBracket(['a', 'b', 'c', 'd']);
    advance(m, 1, 0, 'a');
    advance(m, 1, 1, 'c');
    const final = m.find((x) => x.round === 2)!;
    expect(final).toMatchObject({ player1Id: 'a', player2Id: 'c' });
    expect(advance(m, 2, 0, 'c')).toBeNull();
    expect(() => advance(m, 1, 0, 'z')).toThrow();
    expect(roundName(2, 2)).toBe('Finale');
    expect(roundName(1, 3)).toBe('Viertelfinale');
  });
  it('verlangt mindestens 2 Spieler', () => {
    expect(() => generateBracket(['a'])).toThrow();
  });
});
