// Wiederverwendbare UI-Bausteine: Formularfelder, Auswahlen, Diagramme.
import { esc, state } from './core.js';

export const CH = { TEXT: 0, VOICE: 2, CATEGORY: 4, ANNOUNCEMENT: 5, FORUM: 15 };

export function field(label, control, { hint = '', wide = false } = {}) {
  return `<label class="field ${wide ? 'wide' : ''}"><span>${esc(label)}</span>${control}${hint ? `<small class="hint">${esc(hint)}</small>` : ''}</label>`;
}

export function textChannels() {
  return state.guild.channels.filter((c) => c.type === CH.TEXT || c.type === CH.ANNOUNCEMENT);
}

/** <select> mit Kanälen. name, selected, {none: 'Text für keine Auswahl'} */
export function channelSelect(name, selected, { none = '— keiner —', all = false } = {}) {
  const list = all ? state.guild.channels.filter((c) => c.type !== CH.CATEGORY) : textChannels();
  return `<select name="${esc(name)}" data-nullable>${none !== false ? `<option value="">${esc(none)}</option>` : ''}${list.map((c) =>
    `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${c.type === CH.VOICE ? '🔊' : '#'} ${esc(c.name)}${!c.canSend && c.type !== CH.VOICE ? ' (kein Schreibrecht)' : ''}</option>`).join('')}</select>`;
}

export function roleSelect(name, selected, { none = '— keine —', assignable = false } = {}) {
  const roles = state.guild.roles.filter((r) => !r.managed && (!assignable || r.assignable));
  return `<select name="${esc(name)}" data-nullable>${none !== false ? `<option value="">${esc(none)}</option>` : ''}${roles.map((r) =>
    `<option value="${r.id}" ${r.id === selected ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`;
}

export const roleName = (id) => state.guild.roles.find((r) => r.id === id)?.name ?? 'gelöschte Rolle';
export const roleColor = (id) => { const c = state.guild.roles.find((r) => r.id === id)?.color; return c && c !== '#000000' ? c : '#8f96b0'; };
export const channelName = (id) => { const c = state.guild.channels.find((x) => x.id === id); return c ? `#${c.name}` : 'gelöschter Kanal'; };
export const roleTag = (id) => `<span class="tag"><span class="dot" style="background:${esc(roleColor(id))}"></span>${esc(roleName(id))}</span>`;

/** Mehrfachauswahl als Chips. kind: 'role' | 'channel' */
function pickerItems(kind) {
  return kind === 'role' ? state.guild.roles.filter((r) => !r.managed).map((r) => ({ id: r.id, label: r.name, color: r.color }))
    : textChannels().map((c) => ({ id: c.id, label: `#${c.name}` }));
}

export function picker(name, kind, selected = []) {
  const items = pickerItems(kind);
  return `<div class="picker" data-picker="${esc(name)}" data-kind="${kind}">
    <input type="hidden" name="${esc(name)}" data-json value="${esc(JSON.stringify(selected))}">
    <select data-picker-add><option value="">+ ${kind === 'role' ? 'Rolle' : 'Kanal'} hinzufügen</option>${items.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select>
    <div class="chips"></div>
  </div>`;
}

export function bindPickers(root) {
  for (const p of root.querySelectorAll('[data-picker]')) {
    if (p.dataset.bound) continue;
    p.dataset.bound = '1';
    const hidden = p.querySelector('input[type=hidden]');
    const items = pickerItems(p.dataset.kind);
    const chips = p.querySelector('.chips');
    const render = () => {
      const sel = JSON.parse(hidden.value);
      chips.innerHTML = sel.map((id) => {
        const it = items.find((x) => x.id === id);
        return `<span class="chip">${it?.color ? `<span class="dot" style="background:${esc(it.color)}"></span>` : ''}${esc(it?.label ?? id)}<button type="button" data-remove="${id}" aria-label="Entfernen">×</button></span>`;
      }).join('');
    };
    p.querySelector('[data-picker-add]').addEventListener('change', (e) => {
      const v = e.target.value;
      const sel = JSON.parse(hidden.value);
      if (v && !sel.includes(v)) { sel.push(v); hidden.value = JSON.stringify(sel); render(); }
      e.target.value = '';
    });
    chips.addEventListener('click', (e) => {
      const id = e.target.closest('[data-remove]')?.dataset.remove;
      if (!id) return;
      hidden.value = JSON.stringify(JSON.parse(hidden.value).filter((x) => x !== id));
      render();
    });
    render();
  }
}

export function toggle(name, checked, label = '') {
  return `<label class="check"><span class="switch"><input type="checkbox" name="${esc(name)}" ${checked ? 'checked' : ''}><span class="track"></span></span>${label ? `<span>${esc(label)}</span>` : ''}</label>`;
}

export function options(list, selected) {
  return list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(selected) ? 'selected' : ''}>${esc(l)}</option>`).join('');
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ??= {};
  o[parts.at(-1)] = value;
}

/**
 * Liest ein Formular typisiert aus:
 *  checkbox → boolean, number → Zahl (leer → null), data-json → JSON, data-nullable → '' wird null,
 *  data-list → kommagetrennte Zahlen, data-lines → Zeilen als String-Array. Punkte im Namen erzeugen Objekte.
 */
export function readForm(root) {
  const out = {};
  for (const el of root.querySelectorAll('[name]')) {
    if (el.closest('[data-template]')) continue;
    const n = el.name;
    let v;
    if (el.type === 'checkbox') v = el.checked;
    else if ('json' in el.dataset) v = JSON.parse(el.value || 'null');
    else if (el.type === 'number') v = el.value === '' ? null : Number(el.value);
    else if ('list' in el.dataset) v = el.value.split(/[,\s]+/).filter(Boolean).map(Number);
    else if ('lines' in el.dataset) v = el.value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    else v = el.value;
    if ('nullable' in el.dataset && v === '') v = null;
    setPath(out, n, v);
  }
  return out;
}

/** Gestapeltes Balkendiagramm als SVG. data: [{label, values:[...]}] */
export function barChart(data, colors, { height = 160 } = {}) {
  const W = 640, H = height, pad = 22;
  const max = Math.max(1, ...data.map((d) => d.values.reduce((a, b) => a + b, 0)));
  const bw = (W - pad) / Math.max(1, data.length);
  const bars = data.map((d, i) => {
    let y = H - pad;
    return d.values.map((v, k) => {
      const h = (v / max) * (H - pad * 2);
      y -= h;
      return v ? `<rect x="${pad + i * bw + bw * 0.18}" y="${y}" width="${bw * 0.64}" height="${h}" rx="2" fill="${colors[k]}"><title>${esc(d.label)}: ${v}</title></rect>` : '';
    }).join('');
  }).join('');
  const step = Math.ceil(data.length / 8);
  const labels = data.map((d, i) => (i % step === 0 ? `<text x="${pad + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(d.label)}</text>` : '')).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Diagramm">
    <line x1="${pad}" x2="${W}" y1="${H - pad}" y2="${H - pad}" stroke="var(--line)"/>
    <text x="0" y="${pad}">${max}</text>${bars}${labels}</svg>`;
}

export function pager(page, total, limit) {
  const pages = Math.max(1, Math.ceil(total / limit));
  return `<div class="row" style="justify-content:space-between"><span class="muted small">Seite ${page + 1} von ${pages} · ${total} Einträge</span>
    <span style="display:flex;gap:.4rem"><button class="btn" data-page="${page - 1}" ${page <= 0 ? 'disabled' : ''}>Zurück</button><button class="btn" data-page="${page + 1}" ${page + 1 >= pages ? 'disabled' : ''}>Weiter</button></span></div>`;
}

export const icons = {
  overview: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
  events: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  leveling: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20V14M10 20V9M16 20V4M22 20H2"/></svg>',
  moderation: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/></svg>',
  automod: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  roles: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6M17 3a4 4 0 010 8M22 21c0-3-1.5-5-4-5.7"/></svg>',
  scoreboards: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 01-10 0zM7 6H4a3 3 0 003 4M17 6h3a3 3 0 01-3 4"/></svg>',
  automation: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg>',
  access: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg>',
};
