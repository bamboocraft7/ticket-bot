/**
 * Einfache, sichere Platzhalter-Ersetzung für konfigurierbare Nachrichten.
 * Unterstützt {user}, {user.name}, {server}, {level} usw. Unbekannte Platzhalter bleiben unverändert.
 * Es wird kein Code ausgeführt.
 */
export type TemplateVars = Record<string, string | number | undefined | null>;

export function renderTemplate(template: string, vars: TemplateVars): string {
  return template.replace(/\{([a-zA-Z0-9_.]+)\}/g, (full, key: string) => {
    const v = vars[key];
    return v === undefined || v === null ? full : String(v);
  });
}

/** Entschärft @everyone/@here in von Benutzern stammenden Texten. */
export function neutralizeMassMentions(text: string): string {
  return text.replace(/@(everyone|here)/g, '@​$1');
}
