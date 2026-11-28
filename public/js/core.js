// Kernfunktionen: API-Zugriff, Escaping, Toasts, Modals, Live-Verbindung.

export const state = { me: null, guilds: null, guild: null, status: null, socket: null, liveHandlers: new Set() };

/** HTML-Escaping für ALLE dynamischen Werte (Schutz vor XSS). */
export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Fehler ${status}`);
    this.status = status;
    this.issues = body?.issues || [];
  }
}

export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'voxel' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
export const get = (p) => api('GET', p);
export const gapi = (method, p, body) => api(method, `/guilds/${state.guild.id}${p}`, body);

export function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 4200);
}

/** Zeigt Fehler verständlich an (inkl. Feldfehlern aus der Validierung). */
export function showError(err) {
  if (err instanceof ApiError && err.issues.length) {
    toast(`${err.message}: ${err.issues.map((i) => `${i.path || 'Eingabe'} – ${i.message}`).join('; ')}`, 'bad');
  } else toast(err.message || String(err), 'bad');
}

/** Führt eine Aktion mit Fehlerbehandlung und optionaler Erfolgsmeldung aus. */
export async function attempt(fn, success) {
  try {
    const r = await fn();
    if (success) toast(success, 'ok');
    return r;
  } catch (err) {
    showError(err);
    throw err;
  }
}

export function confirmDialog(text, action = 'Löschen') {
  return new Promise((resolve) => {
    modal({ title: 'Bitte bestätigen', body: `<p>${esc(text)}</p>`, submit: action, danger: true, onSubmit: () => { resolve(true); return true; }, onClose: () => resolve(false) });
  });
}

/**
 * Modal mit Formular. onSubmit(form) → true/Promise<true> schließt das Modal.
 * Inhalte werden per bind(el) zusätzlich verdrahtet.
 */
export function modal({ title, body, submit = 'Speichern', danger = false, onSubmit, onClose, bind, wide = false }) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<form class="modal" ${wide ? 'style="width:min(920px,100%)"' : ''} novalidate>
    <header><h3>${esc(title)}</h3><button type="button" class="btn ghost" data-close aria-label="Schließen">✕</button></header>
    <div class="body">${body}</div>
    <footer><button type="button" class="btn" data-close>Abbrechen</button>${onSubmit ? `<button class="btn ${danger ? 'danger' : 'primary'}" type="submit">${esc(submit)}</button>` : ''}</footer>
  </form>`;
  const form = back.querySelector('form');
  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    back.remove();
    document.removeEventListener('keydown', onKey);
    if (!result && onClose) onClose();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(false); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(false); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (await onSubmit(form)) close(true);
    } catch (err) {
      showError(err);
    } finally {
      btn.disabled = false;
    }
  });
  document.body.append(back);
  bind?.(form);
  form.querySelector('input,select,textarea')?.focus();
  return { close: () => close(true), el: form };
}

// ───── Benutzernamen auflösen (mit Cache) ─────
const userCache = new Map();
export async function resolveUsers(ids) {
  const missing = [...new Set(ids)].filter((id) => id && !userCache.has(id));
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const res = await gapi('POST', '/users/resolve', { ids: chunk }).catch(() => ({}));
    for (const id of chunk) userCache.set(id, res[id] || { name: `Unbekannt (${id.slice(-4)})`, avatar: '' });
  }
  return (id) => userCache.get(id) || { name: id, avatar: '' };
}

export function person(u, extra = '') {
  return `<span class="person">${u.avatar ? `<img src="${esc(u.avatar)}" alt="" loading="lazy">` : '<img alt="">'}<span>${esc(u.name)}</span>${extra}</span>`;
}

// ───── Live-Verbindung ─────
export function connectLive() {
  if (state.socket || !window.io) return;
  state.socket = window.io({ withCredentials: true });
  state.socket.on('status', (s) => { state.status = s; document.dispatchEvent(new CustomEvent('bot-status', { detail: s })); });
  state.socket.on('live', (m) => { for (const h of state.liveHandlers) h(m); });
  state.socket.on('connect', () => { if (state.guild) state.socket.emit('subscribe', state.guild.id); });
}
export function subscribeGuild(id) { state.socket?.emit('subscribe', id); }

export function fmtDate(d, opts = { dateStyle: 'medium', timeStyle: 'short' }) {
  return new Intl.DateTimeFormat('de-DE', opts).format(new Date(d));
}
export function relTime(d) {
  const diff = (new Date(d).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat('de', { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}
export const num = (n) => Number(n || 0).toLocaleString('de-DE');
