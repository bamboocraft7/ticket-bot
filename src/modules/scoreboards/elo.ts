/** ELO-Berechnung (rein, testbar). */

export function expectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}

/** Klassisches 1v1-ELO. scoreA: 1 = Sieg A, 0 = Niederlage A, 0.5 = Remis */
export function eloDelta(ratingA: number, ratingB: number, scoreA: number, k = 32): number {
  return Math.round(k * (scoreA - expectedScore(ratingA, ratingB)));
}

/**
 * Team-ELO: Jedes Team spielt gegen das Durchschnittsrating der anderen Teams.
 * winningTeam === null → Unentschieden für alle.
 * Rückgabe: Rating-Änderung pro Team (gilt für jedes Teammitglied).
 */
export function teamEloDeltas(teamRatings: Map<number, number[]>, winningTeam: number | null, k = 32): Map<number, number> {
  const avg = new Map<number, number>();
  for (const [t, rs] of teamRatings) avg.set(t, rs.reduce((a, b) => a + b, 0) / Math.max(1, rs.length));
  const out = new Map<number, number>();
  for (const [t, ra] of avg) {
    let delta = 0;
    for (const [o, rb] of avg) {
      if (o === t) continue;
      if (winningTeam === null) delta += k * (0.5 - expectedScore(ra, rb));
      else if (t === winningTeam) delta += k * (1 - expectedScore(ra, rb));
      else if (o === winningTeam) delta += k * (0 - expectedScore(ra, rb));
      // Verlierer untereinander: kein Einfluss
    }
    out.set(t, Math.round(delta));
  }
  return out;
}

/** Sortiert Einträge passend zum Scoreboard-Typ. */
export function compareEntries(
  type: 'POINTS' | 'ELO' | 'HIGHSCORE', lowerIsBetter: boolean,
) {
  return (a: { points: number; rating: number; highscore: number | null; wins: number }, b: typeof a) => {
    if (type === 'ELO') return b.rating - a.rating || b.wins - a.wins;
    if (type === 'HIGHSCORE') {
      const av = a.highscore, bv = b.highscore;
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return lowerIsBetter ? av - bv : bv - av;
    }
    return b.points - a.points || b.wins - a.wins;
  };
}

/** Ist der neue Wert ein besserer Highscore? */
export function isBetterScore(newValue: number, old: number | null, lowerIsBetter: boolean): boolean {
  if (old === null) return true;
  return lowerIsBetter ? newValue < old : newValue > old;
}
