/** Reine Logik für Rollenmenüs (testbar). */

/** Normalisiert ein Emoji ("<:name:id>", "<a:name:id>" oder Unicode) zu einem Vergleichsschlüssel. */
export function emojiKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/<a?:\w{2,32}:(\d{17,20})>/);
  if (m) return m[1]!;
  return raw.trim();
}

/** Für Komponenten: {id,name,animated} oder {name} */
export function parseComponentEmoji(raw: string | null | undefined): { id?: string; name?: string; animated?: boolean } | undefined {
  if (!raw) return undefined;
  const m = raw.match(/<(a?):(\w{2,32}):(\d{17,20})>/);
  if (m) return { id: m[3], name: m[2], animated: m[1] === 'a' };
  return { name: raw.trim() };
}

/**
 * Berechnet Rollenänderungen für eine Auswahl.
 * @param menuRoles  alle Rollen des Menüs
 * @param current    aktuelle Rollen des Mitglieds
 * @param selected   gewünschte Rollen aus dem Menü (Select: komplette Auswahl, Button/Reaktion: Toggle-Ziel)
 * @param mode       'set' (Select-Menü: alles Nicht-Gewählte entfernen) | 'toggle' | 'add' | 'remove'
 */
export function computeRoleChanges(
  menuRoles: string[], current: string[], selected: string[], mode: 'set' | 'toggle' | 'add' | 'remove', exclusive: boolean,
): { add: string[]; remove: string[] } {
  const cur = new Set(current);
  const menu = new Set(menuRoles);
  let add: string[] = [];
  let remove: string[] = [];
  if (mode === 'set') {
    const want = new Set(exclusive ? selected.slice(0, 1) : selected);
    add = [...want].filter((r) => menu.has(r) && !cur.has(r));
    remove = menuRoles.filter((r) => cur.has(r) && !want.has(r));
  } else {
    for (const r of selected.filter((x) => menu.has(x))) {
      const has = cur.has(r);
      const shouldAdd = mode === 'add' || (mode === 'toggle' && !has);
      if (shouldAdd && !has) add.push(r);
      if (!shouldAdd && has) remove.push(r);
    }
    if (exclusive && add.length) {
      const keep = add[add.length - 1]!;
      add = [keep];
      remove = [...new Set([...remove, ...menuRoles.filter((r) => r !== keep && cur.has(r))])];
    }
  }
  return { add, remove };
}

export type Condition = 'MEMBER_DAYS' | 'MESSAGE_COUNT' | 'LEVEL' | 'HAS_ROLE';

export interface ConditionFacts { memberDays: number; messages: number; level: number; roles: string[] }

export function conditionMet(condition: Condition, value: string, facts: ConditionFacts): boolean {
  switch (condition) {
    case 'MEMBER_DAYS': return facts.memberDays >= Number(value);
    case 'MESSAGE_COUNT': return facts.messages >= Number(value);
    case 'LEVEL': return facts.level >= Number(value);
    case 'HAS_ROLE': return facts.roles.includes(value);
    default: return false;
  }
}
