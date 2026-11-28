/** Single-Elimination-Turnierbaum (rein, testbar). */

export interface BracketMatch { round: number; slot: number; player1Id: string | null; player2Id: string | null; winnerId: string | null }

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/** Standard-Setzreihenfolge (1 vs 16, 8 vs 9 …), damit Top-Seeds sich spät treffen. */
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

/**
 * Erzeugt alle Matches. players: nach Seed sortiert (Index 0 = Seed 1).
 * Freilose (Byes) werden in Runde 1 direkt aufgelöst und weitergereicht.
 */
export function generateBracket(players: string[]): BracketMatch[] {
  if (players.length < 2) throw new Error('Mindestens 2 Spieler nötig');
  const size = nextPowerOfTwo(players.length);
  const order = seedOrder(size);
  const rounds = Math.log2(size);
  const matches: BracketMatch[] = [];
  for (let slot = 0; slot < size / 2; slot++) {
    const p1 = players[order[slot * 2]! - 1] ?? null;
    const p2 = players[order[slot * 2 + 1]! - 1] ?? null;
    matches.push({ round: 1, slot, player1Id: p1, player2Id: p2, winnerId: p1 && !p2 ? p1 : !p1 && p2 ? p2 : null });
  }
  for (let r = 2; r <= rounds; r++) {
    for (let slot = 0; slot < size / 2 ** r; slot++) matches.push({ round: r, slot, player1Id: null, player2Id: null, winnerId: null });
  }
  // Byes weiterreichen
  for (const m of matches.filter((x) => x.round === 1 && x.winnerId)) advance(matches, m.round, m.slot, m.winnerId!);
  return matches;
}

/** Setzt den Sieger eines Matches in das Folge-Match. Gibt das Folge-Match zurück (oder null beim Finale). */
export function advance(matches: BracketMatch[], round: number, slot: number, winnerId: string): BracketMatch | null {
  const m = matches.find((x) => x.round === round && x.slot === slot);
  if (!m) throw new Error('Match nicht gefunden');
  if (winnerId !== m.player1Id && winnerId !== m.player2Id) throw new Error('Sieger ist kein Teilnehmer dieses Matches');
  m.winnerId = winnerId;
  const next = matches.find((x) => x.round === round + 1 && x.slot === Math.floor(slot / 2));
  if (!next) return null;
  if (slot % 2 === 0) next.player1Id = winnerId; else next.player2Id = winnerId;
  return next;
}

export function totalRounds(matches: BracketMatch[]): number {
  return Math.max(...matches.map((m) => m.round));
}

export function roundName(round: number, total: number): string {
  const fromEnd = total - round;
  if (fromEnd === 0) return 'Finale';
  if (fromEnd === 1) return 'Halbfinale';
  if (fromEnd === 2) return 'Viertelfinale';
  return `Runde ${round}`;
}
