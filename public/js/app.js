// Einstieg: Routing (Hash-basiert), Layout, Login- und Serverauswahl.
import { state, esc, get, toast, connectLive, subscribeGuild, showError, num } from './core.js';
import { icons } from './ui.js';
import overview from './pages/overview.js';
import events from './pages/events.js';
import leveling from './pages/leveling.js';
import moderation from './pages/moderation.js';
import automod from './pages/automod.js';
import roles from './pages/roles.js';
import scoreboards from './pages/scoreboards.js';
import automation from './pages/automation.js';
import access from './pages/access.js';
import settings from './pages/settings.js';
import publicBoard from './pages/public.js';

const root = document.getElementById('root');

const NAV = [
  { group: 'Server' },
  { id: 'overview', label: 'Übersicht', page: overview },
  { id: 'settings', label: 'Einstellungen', page: settings },
  { group: 'Community' },
  { id: 'events', label: 'Events', page: events, module: 'events' },
  { id: 'leveling', label: 'Level & XP', page: leveling, module: 'leveling' },
  { id: 'roles', label: 'Rollen', page: roles, module: 'roles' },
  { id: 'scoreboards', label: 'Scoreboards', page: scoreboards, module: 'scoreboards' },
  { group: 'Sicherheit' },
  { id: 'moderation', label: 'Moderation', page: moderation, module: 'moderation' },
  { id: 'automod', label: 'AutoMod', page: automod, module: 'moderation', icon: 'automod' },
  { group: 'Steuerung' },
  { id: 'automation', label: 'Automatisierung', page: automation, module: 'automation' },
  { id: 'access', label: 'Berechtigungen', page: access, admin: true },
];

function guildIcon(g) {
  return `<span class="guild-icon">${g.icon ? `<img src="${esc(g.icon)}" alt="">` : esc(g.name.slice(0, 2).toUpperCase())}</span>`;
}

// ───────── Landing ─────────
async function renderLanding() {
  const status = await get('/status').catch(() => null);
  const strips = [
    ['Events', 'Zu- und Absagen, Wartelisten, Erinnerungen, Serien'],
    ['Level & XP', 'Aktivität belohnen, Levelkarten, Rollen ab Level X'],
    ['Moderation', 'Verwarnungen, Sperren, AutoMod und Raid-Schutz'],
    ['Rollen', 'Per Reaktion, Button oder Auswahlmenü'],
    ['Scoreboards', 'ELO, Highscores, Saisons und Turniere'],
    ['Automatisierung', 'Eigene Befehle, Trigger, Wenn-Dann-Abläufe'],
  ];
  root.innerHTML = `<div class="landing">
    <header><span class="brand"><span class="brand-mark"></span>Voxel Bot</span><a class="btn" href="/auth/login">Anmelden</a></header>
    <main class="hero">
      <div>
        <h1>Ein Bot. Ein Pult. Dein ganzer Server.</h1>
        <p class="lead">Voxel Bot vereint Events, Level, Moderation, Rollenmenüs, Ranglisten und Automatisierungen. Jedes Modul schaltest du einzeln an oder aus – hier im Dashboard oder mit <b>/module</b> direkt in Discord.</p>
        <div class="actions">
          <a class="btn primary big" href="/auth/login">Mit Discord anmelden</a>
          <button class="btn big" data-invite>Bot einladen</button>
        </div>
        <p class="muted small" style="margin-top:1.4rem">${status?.online ? `Online auf ${num(status.guilds)} Servern · ${status.ping} ms Latenz` : status ? 'Der Bot ist gerade offline.' : 'Bot-Status nicht erreichbar.'}</p>
      </div>
      <div class="console console-boot" aria-label="Module">
        <div class="console-head"><span>Module</span><span>${status?.online ? '<span class="lamp on" style="display:inline-block"></span> live' : 'offline'}</span></div>
        ${strips.map(([n, d]) => `<div class="strip"><span class="lamp ${status?.online ? 'on' : 'off'}"></span><div><div class="name">${n}</div><div class="desc">${d}</div></div><span class="switch"><input type="checkbox" checked disabled aria-label="${n}"><span class="track"></span></span></div>`).join('')}
      </div>
    </main>
    <footer class="muted small"><span>Daten werden pro Server getrennt gespeichert.</span><span>Voxel Bot</span></footer>
  </div>`;
  root.querySelector('[data-invite]').addEventListener('click', invite);
}

async function invite(guildId) {
  const { url } = await get('/invite');
  window.open(typeof guildId === 'string' ? `${url}&guild_id=${guildId}&disable_guild_select=true` : url, '_blank', 'noopener');
}

// ───────── Serverauswahl ─────────
async function renderServers() {
  root.innerHTML = '<div class="spinner"></div>';
  state.guilds = await get('/guilds');
  root.innerHTML = `<div class="landing" style="grid-template-rows:auto 1fr">
    <header><span class="brand"><span class="brand-mark"></span>Voxel Bot</span>
      <span class="user-row">${state.me.avatar ? `<img src="${esc(state.me.avatar)}" alt="">` : ''}${esc(state.me.username)} <button class="btn ghost" data-logout>Abmelden</button></span></header>
    <main style="padding:1rem clamp(1rem,4vw,3rem) 3rem;max-width:1240px;margin:0 auto;width:100%">
      <div class="page-head"><div><h1>Server auswählen</h1><p>Du siehst Server, auf denen du „Server verwalten“ hast oder Dashboard-Zugriff bekommen hast.</p></div></div>
      ${state.guilds.length ? `<div class="guild-grid">${state.guilds.map((g) => g.botPresent
        ? `<a class="guild-tile" href="#/guild/${g.id}/overview">${guildIcon(g)}<div><b>${esc(g.name)}</b><div class="muted small">${num(g.memberCount)} Mitglieder · ${g.access === 'ADMIN' ? 'Admin' : g.access === 'EDITOR' ? 'Bearbeiten' : 'Lesen'}</div></div></a>`
        : `<button class="guild-tile absent" data-invite="${g.id}" style="text-align:left;cursor:pointer;font:inherit">${guildIcon(g)}<div><b>${esc(g.name)}</b><div class="small" style="color:var(--signal)">Bot hinzufügen</div></div></button>`).join('')}</div>`
        : '<div class="panel empty"><p>Keine Server gefunden, die du verwalten kannst.</p><button class="btn primary" data-invite>Bot zu einem Server einladen</button></div>'}
    </main></div>`;
  root.querySelector('[data-logout]').addEventListener('click', logout);
  for (const b of root.querySelectorAll('[data-invite]')) b.addEventListener('click', () => invite(b.dataset.invite));
}

async function logout() {
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  state.me = null;
  location.hash = '#/';
  route();
}

// ───────── Server-Layout ─────────
let currentPage = null;
async function renderGuild(guildId, pageId, rest) {
  if (!state.guild || state.guild.id !== guildId) {
    root.innerHTML = '<div class="spinner"></div>';
    state.guild = await get(`/guilds/${guildId}`);
    subscribeGuild(guildId);
  }
  const entry = NAV.find((n) => n.id === pageId) || NAV[1];
  const g = state.guild;
  const modEnabled = (m) => g.modules.find((x) => x.name === m)?.enabled;
  root.innerHTML = `<div class="app">
    <aside class="sidebar" aria-label="Navigation">
      <a class="guild-switch" href="#/servers" title="Server wechseln">${guildIcon(g)}<span style="min-width:0"><b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.name)}</b><span class="muted small">Server wechseln</span></span></a>
      <nav class="nav">${NAV.map((n) => {
        if (n.group) return `<div class="nav-group">${n.group}</div>`;
        if (n.admin && g.access !== 'ADMIN') return '';
        const lamp = n.module ? `<span class="lamp ${modEnabled(n.module) ? 'on' : 'off'}" title="${modEnabled(n.module) ? 'aktiv' : 'deaktiviert'}"></span>` : '';
        return `<a href="#/guild/${g.id}/${n.id}" class="${n.id === entry.id ? 'active' : ''}">${icons[n.icon || n.id]}${n.label}${lamp}</a>`;
      }).join('')}</nav>
      <div class="side-foot">
        <div class="botcard" data-botcard></div>
        <div class="user-row">${state.me.avatar ? `<img src="${esc(state.me.avatar)}" alt="">` : ''}<span style="flex:1">${esc(state.me.username)}</span><button class="btn ghost" data-logout>Abmelden</button></div>
      </div>
    </aside>
    <div>
      <div class="topbar"><button class="btn ghost" data-menu aria-label="Menü">${icons.menu}</button><b>${esc(entry.label)}</b><span class="guild-icon" style="width:28px;height:28px">${g.icon ? `<img src="${esc(g.icon)}" alt="">` : ''}</span></div>
      <main class="main" id="page"><div class="spinner"></div></main>
    </div>
  </div>`;
  const app = root.querySelector('.app');
  root.querySelector('[data-menu]').addEventListener('click', () => app.classList.toggle('nav-open'));
  root.querySelector('.sidebar').addEventListener('click', (e) => { if (e.target.closest('a')) app.classList.remove('nav-open'); });
  root.querySelector('[data-logout]').addEventListener('click', logout);
  if (!state.status) state.status = await get('/status').catch(() => null);
  updateBotCard(state.status);
  const pageEl = document.getElementById('page');
  state.liveHandlers.clear();
  currentPage = entry.page;
  try {
    await entry.page.render(pageEl, { rest, reload: () => entry.page.render(pageEl, { rest, reload: () => {} }) });
  } catch (err) {
    showError(err);
    pageEl.innerHTML = `<div class="panel empty"><p>${esc(err.message)}</p></div>`;
  }
}

function updateBotCard(s) {
  const el = document.querySelector('[data-botcard]');
  if (!el || !s) return;
  const degraded = s.modules?.some((m) => m.degraded);
  el.innerHTML = `${s.avatar ? `<img src="${esc(s.avatar)}" alt="">` : ''}<div style="flex:1"><b>${esc(s.tag || 'Bot')}</b><div class="muted">${s.online ? `${s.ping} ms · ${num(s.guilds)} Server` : 'offline'}</div></div><span class="lamp ${s.online ? (degraded ? 'degraded' : 'on') : 'off'}"></span>`;
}
document.addEventListener('bot-status', (e) => updateBotCard(e.detail));

/** Nach Modul-Umschaltung Navigation aktualisieren */
export function refreshGuildMeta(modules) {
  if (modules) state.guild.modules = modules;
  for (const a of document.querySelectorAll('.nav a')) {
    const id = a.getAttribute('href').split('/').pop();
    const n = NAV.find((x) => x.id === id);
    const lamp = a.querySelector('.lamp');
    if (n?.module && lamp) lamp.className = `lamp ${state.guild.modules.find((m) => m.name === n.module)?.enabled ? 'on' : 'off'}`;
  }
}

// ───────── Router ─────────
async function route() {
  for (const m of document.querySelectorAll('.modal-back')) m.remove(); // offene Dialoge beim Seitenwechsel schließen
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  try {
    if (parts[0] === 'public' && parts[1]) return await publicBoard.render(root, { guildId: parts[1], boardId: parts[3] });
    if (!state.me) state.me = await get('/me').catch(() => null);
    if (!state.me) return await renderLanding();
    connectLive();
    if (parts[0] === 'guild' && parts[1]) return await renderGuild(parts[1], parts[2] || 'overview', parts.slice(3));
    state.guild = null;
    return await renderServers();
  } catch (err) {
    if (err.status === 401) { state.me = null; return renderLanding(); }
    if (err.status === 403 || err.status === 404) { toast(err.message, 'bad'); location.hash = '#/servers'; return; }
    showError(err);
  }
}
window.addEventListener('hashchange', route);
route();
