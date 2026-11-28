import { state, esc, gapi, attempt, modal, confirmDialog } from '../core.js';
import { field, options, readForm, picker, bindPickers, toggle } from '../ui.js';

const TYPES = {
  SPAM: { label: 'Spam', desc: 'Zu viele Nachrichten in kurzer Zeit', fields: [['maxMessages', 'Max. Nachrichten', 5], ['perSeconds', 'pro Sekunden', 5]] },
  FLOOD: { label: 'Flood', desc: 'Wiederholte Nachrichten, zu viele Zeilen oder Zeichen', fields: [['maxDuplicates', 'Max. gleiche Nachrichten', 3], ['maxLines', 'Max. Zeilen', 15], ['maxRepeatedChars', 'Max. gleiche Zeichen in Folge', 15]] },
  LINKS: { label: 'Links', desc: 'Links außer erlaubten Domains', lists: [['allowedDomains', 'Erlaubte Domains (eine pro Zeile)']] },
  INVITES: { label: 'Einladungen', desc: 'Discord-Einladungslinks', lists: [['allowedCodes', 'Erlaubte Einladungscodes']] },
  BADWORDS: { label: 'Schimpfwörter', desc: 'Wortliste mit Schutz gegen Umgehungen (Leetspeak, Trennzeichen)', lists: [['words', 'Wörter (eine pro Zeile)']] },
  KEYWORDS: { label: 'Eigene Wortliste', desc: 'Benutzerdefinierte Begriffe', lists: [['words', 'Begriffe (eine pro Zeile)']] },
  CAPS: { label: 'Großbuchstaben', desc: 'Nachrichten überwiegend in Großbuchstaben', fields: [['minLength', 'Ab Länge', 10], ['maxPercent', 'Max. Anteil (%)', 70]] },
  MENTIONS: { label: 'Massen-Erwähnungen', desc: 'Viele @Erwähnungen', fields: [['max', 'Max. Erwähnungen', 5]], bools: [['blockEveryone', '@everyone/@here blockieren']] },
  EMOJIS: { label: 'Emoji-Spam', desc: 'Zu viele Emojis', fields: [['max', 'Max. Emojis', 10]] },
  ZALGO: { label: 'Zalgo', desc: 'Text mit gestapelten Sonderzeichen', fields: [] },
  CUSTOM_REGEX: { label: 'Eigene Regel (Regex)', desc: 'Regulärer Ausdruck – gefährliche Muster werden abgelehnt', strings: [['pattern', 'Muster'], ['flags', 'Flags (i, m, s, u)']] },
};
const ACTIONS = [['DELETE', 'Nachricht löschen'], ['WARN', 'Verwarnen'], ['TIMEOUT', 'Timeout'], ['KICK', 'Kicken'], ['BAN', 'Bannen'], ['LOG', 'Nur protokollieren']];

function configFields(type, cfg = {}) {
  const t = TYPES[type];
  return [
    ...(t.fields ?? []).map(([k, l, d]) => field(l, `<input type="number" name="config.${k}" value="${cfg[k] ?? d}">`)),
    ...(t.lists ?? []).map(([k, l]) => field(l, `<textarea name="config.${k}" data-lines>${esc((cfg[k] ?? []).join('\n'))}</textarea>`, { wide: true })),
    ...(t.strings ?? []).map(([k, l]) => field(l, `<input name="config.${k}" value="${esc(cfg[k] ?? (k === 'flags' ? 'i' : ''))}">`)),
    ...(t.bools ?? []).map(([k, l]) => `<div>${toggle(`config.${k}`, cfg[k] ?? true, l)}</div>`),
  ].join('');
}

function ruleForm(rule) {
  const type = rule?.type ?? 'KEYWORDS';
  return `<div class="form-grid">
    ${field('Name', `<input name="name" required maxlength="60" value="${esc(rule?.name ?? '')}">`)}
    ${field('Art', `<select name="type" data-type ${rule ? 'disabled' : ''}>${options(Object.entries(TYPES).map(([k, v]) => [k, v.label]), type)}</select>`)}
    <div class="wide form-grid" data-config>${configFields(type, rule?.config)}</div>
    <div class="wide"><span class="hint">Maßnahmen (in dieser Reihenfolge)</span><div class="chips">${ACTIONS.map(([k, l]) => `<label class="chip" style="padding-right:.6rem"><input type="checkbox" data-action value="${k}" ${(rule?.actions ?? ['DELETE']).includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div></div>
    ${field('Timeout-Dauer (Sekunden)', `<input type="number" name="timeoutSeconds" min="10" max="2419200" value="${rule?.timeoutSeconds ?? 300}">`)}
    <div>${toggle('enabled', rule?.enabled ?? true, 'Regel aktiv')}</div>
    ${field('Ausgenommene Rollen', picker('exemptRoles', 'role', rule?.exemptRoles ?? []), { wide: true })}
    ${field('Ausgenommene Kanäle', picker('exemptChannels', 'channel', rule?.exemptChannels ?? []), { wide: true })}
  </div>`;
}

export default {
  async render(el) {
    const canEdit = state.guild.access !== 'VIEWER';
    const draw = async () => {
      const rules = await gapi('GET', '/moderation/automod');
      el.innerHTML = `<div class="page-head"><div><h1>AutoMod</h1><p>Regeln prüfen jede Nachricht. Moderatoren (Nachrichten verwalten) sind immer ausgenommen. Pro Nachricht greift die erste passende Regel.</p></div>
        ${canEdit ? `<div style="display:flex;gap:.5rem;flex-wrap:wrap">${rules.length < 3 ? '<button class="btn" data-defaults>Empfohlene Regeln anlegen</button>' : ''}<button class="btn primary" data-new>Regel hinzufügen</button></div>` : ''}</div>
        <div class="switchboard">${rules.map((r) => `<div class="strip"><span class="lamp ${r.enabled ? 'on' : 'off'}"></span>
          <div><div class="name">${esc(r.name)} <span class="tag">${TYPES[r.type]?.label ?? r.type}</span></div><div class="desc">${TYPES[r.type]?.desc ?? ''}</div>
          <div class="meta">${r.actions.map((a) => `<span class="cmd">${ACTIONS.find((x) => x[0] === a)?.[1]}</span>`).join('')}${r.exemptRoles.length + r.exemptChannels.length ? `<span class="cmd">${r.exemptRoles.length + r.exemptChannels.length} Ausnahmen</span>` : ''}</div></div>
          ${canEdit ? `<div style="display:flex;gap:.4rem;align-items:center"><button class="btn" data-edit="${r.id}">Bearbeiten</button><button class="btn danger" data-del="${r.id}">Löschen</button><span class="switch"><input type="checkbox" data-toggle="${r.id}" ${r.enabled ? 'checked' : ''} aria-label="Regel aktiv"><span class="track"></span></span></div>` : ''}
        </div>`).join('') || '<div class="empty"><p>Noch keine Regeln. Starte mit den empfohlenen Regeln gegen Spam, Einladungen und Beleidigungen.</p></div>'}</div>`;

      const open = (rule) => modal({
        title: rule ? 'Regel bearbeiten' : 'Neue Regel', body: ruleForm(rule), wide: true,
        bind: (f) => {
          bindPickers(f);
          f.querySelector('[data-type]').addEventListener('change', (e) => { f.querySelector('[data-config]').innerHTML = configFields(e.target.value); });
        },
        onSubmit: async (f) => {
          const d = readForm(f);
          d.type = rule?.type ?? f.querySelector('[data-type]').value;
          d.actions = [...f.querySelectorAll('[data-action]:checked')].map((x) => x.value);
          d.config = d.config ?? {};
          await attempt(() => (rule ? gapi('PATCH', `/moderation/automod/${rule.id}`, d) : gapi('POST', '/moderation/automod', d)), 'Regel gespeichert');
          draw();
          return true;
        },
      });
      el.querySelector('[data-new]')?.addEventListener('click', () => open(null));
      el.querySelector('[data-defaults]')?.addEventListener('click', async () => { const r = await attempt(() => gapi('POST', '/moderation/automod/defaults', {})); if (r) { draw(); } });
      for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => open(rules.find((r) => r.id === b.dataset.edit));
      for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Regel löschen?')) { await attempt(() => gapi('DELETE', `/moderation/automod/${b.dataset.del}`), 'Gelöscht'); draw(); } };
      for (const t of el.querySelectorAll('[data-toggle]')) t.onchange = async () => {
        try { await attempt(() => gapi('PATCH', `/moderation/automod/${t.dataset.toggle}`, { enabled: t.checked }), t.checked ? 'Regel aktiviert' : 'Regel deaktiviert'); t.closest('.strip').querySelector('.lamp').className = `lamp ${t.checked ? 'on' : 'off'}`; } catch { t.checked = !t.checked; }
      };
    };
    await draw();
  },
};
