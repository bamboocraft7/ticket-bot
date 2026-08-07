const listEl = document.getElementById('ticket-list');
const detailEl = document.getElementById('detail');
const emptyEl = document.getElementById('detail-empty');
const statsEl = document.getElementById('stats');
const searchEl = document.getElementById('search');
const logoutBtn = document.getElementById('logout');

const settingsModal = document.getElementById('settings-modal');
const settingsRole = document.getElementById('settings-role');
const settingsCategory = document.getElementById('settings-category');
const settingsLog = document.getElementById('settings-logchannel');
const settingsServer = document.getElementById('settings-server');
const settingsStatus = document.getElementById('settings-status');
const settingsEmbedTitle = document.getElementById('settings-embed-title');
const settingsEmbedMessage = document.getElementById('settings-embed-message');
const settingsEmbedColor = document.getElementById('settings-embed-color');

let currentSetup = null;

let allTickets = [];
let selectedId = null;

const socket = io();
socket.emit('auth', sessionStorage.getItem('dash_pw') || '');
socket.on('ticket:new', () => {
  loadData();
  flashList();
});
socket.on('ticket:update', (t) => {
  loadData();
  if (selectedId === t.id) openDetail(t.id);
});
socket.on('ticket:deleted', () => {
  loadData();
  selectedId = null;
  detailEl.classList.add('hidden');
  emptyEl.classList.remove('hidden');
});

function fmtTime(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
}

function esc(s) {
  const div = document.createElement('div');
  div.textContent = String(s ?? '');
  return div.innerHTML;
}

function statusBadge(t) {
  const cls = t.status === 'open' ? 'badge-open' : 'badge-closed';
  const label = t.status === 'open' ? 'Offen' : 'Geschlossen';
  return `<span class="badge ${cls}">${label}</span>`;
}

function renderStats(s) {
  statsEl.innerHTML = `
    <span class="chip"><span class="chip-dot total"></span>Gesamt: ${s.total}</span>
    <span class="chip"><span class="chip-dot open"></span>Offen: ${s.open}</span>
    <span class="chip"><span class="chip-dot closed"></span>Geschlossen: ${s.closed}</span>
  `;
}

function renderList(filter) {
  const q = (filter || '').toLowerCase();
  const items = allTickets.filter(
    (t) =>
      !q ||
      t.id.toLowerCase().includes(q) ||
      t.user_name.toLowerCase().includes(q) ||
      t.topic.toLowerCase().includes(q)
  );
  if (!items.length) {
    listEl.innerHTML = '<div class="empty-list">Keine Tickets gefunden.</div>';
    return;
  }
  listEl.innerHTML = items
    .map(
      (t) => `
      <div class="ticket-item ${t.id === selectedId ? 'active' : ''} ${t.status}" data-id="${esc(t.id)}">
        <div class="ticket-item-top">
          <strong>${esc(t.id)}</strong>
          ${statusBadge(t)}
        </div>
        <div class="ticket-item-user">${esc(t.user_name)}</div>
        <div class="ticket-item-topic">${esc(t.topic)}</div>
        <div class="ticket-item-time">${fmtTime(t.created_at)}</div>
      </div>`
    )
    .join('');
  listEl.querySelectorAll('.ticket-item').forEach((el) => {
    el.addEventListener('click', () => openDetail(el.dataset.id));
  });
}

async function loadData() {
  try {
    const [tickets, stats] = await Promise.all([
      fetch('/api/tickets').then((r) => r.json()),
      fetch('/api/stats').then((r) => r.json()),
    ]);
    allTickets = tickets;
    renderStats(stats);
    renderList(searchEl.value);
  } catch (err) {
    console.error(err);
  }
}

async function openDetail(id) {
  selectedId = id;
  renderList(searchEl.value);
  const t = await fetch('/api/tickets/' + id).then((r) => r.json());
  if (!t || t.error) return;
  emptyEl.classList.add('hidden');
  detailEl.classList.remove('hidden');

  const claimed = t.claimed_by_name
    ? `<div class="detail-row"><span>Übernommen von:</span><span>${esc(t.claimed_by_name)}</span></div>`
    : '';
  const transcript = t.transcript && t.transcript.length
    ? t.transcript
        .map(
          (m) => `
          <div class="msg ${m.bot ? 'msg-bot' : ''}">
            <div class="msg-head">
              <span class="msg-author">${esc(m.author)}</span>
              <span class="msg-time">${fmtTime(m.timestamp)}</span>
            </div>
            <div class="msg-content">${esc(m.content)}</div>
          </div>`
        )
        .join('')
    : '<div class="empty-list">Kein Transkript vorhanden.</div>';

  const actionBtn =
    t.status === 'open'
      ? '<button class="btn btn-danger" id="btn-close">🔒 Ticket schließen</button>'
      : '<button class="btn btn-success" id="btn-reopen">🔓 Ticket wieder öffnen</button>';

  const deleteBtn = t.status === 'closed'
    ? '<button class="btn btn-delete" id="btn-delete">🗑️ Ticket löschen</button>'
    : '';

  detailEl.innerHTML = `
    <div class="detail-head">
      <h2>${esc(t.id)} ${statusBadge(t)}</h2>
      <div class="detail-actions">
        ${actionBtn}
        ${deleteBtn}
        <button class="btn btn-ghost" id="btn-copy">📋 Transkript kopieren</button>
      </div>
    </div>
    <div class="detail-info">
      <div class="detail-row"><span>Benutzer:</span><b>${esc(t.user_name)}</b></div>
      <div class="detail-row"><span>Thema:</span><b>${esc(t.topic)}</b></div>
      <div class="detail-row"><span>Erstellt:</span><span>${fmtTime(t.created_at)}</span></div>
      ${t.closed_at ? `<div class="detail-row"><span>Geschlossen:</span><span>${fmtTime(t.closed_at)}</span></div>` : ''}
      ${t.closed_by ? `<div class="detail-row"><span>Geschlossen von:</span><span>${esc(t.closed_by)}</span></div>` : ''}
      ${claimed}
    </div>
    <div class="detail-transcript">${transcript}</div>
  `;

  const closeBtn = document.getElementById('btn-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', async () => {
      const r = await fetch('/api/tickets/' + id + '/close', { method: 'POST' });
      const d = await r.json();
      if (!r.ok) {
        alert('Fehler: ' + (d.error || 'unbekannt'));
        return;
      }
      loadData();
      openDetail(id);
    });
  }

  const reopenBtn = document.getElementById('btn-reopen');
  if (reopenBtn) {
    reopenBtn.addEventListener('click', async () => {
      const r = await fetch('/api/tickets/' + id + '/reopen', { method: 'POST' });
      const d = await r.json();
      if (!r.ok) {
        alert('Fehler: ' + (d.error || 'unbekannt'));
        return;
      }
      loadData();
      openDetail(id);
    });
  }

  const copyBtn = document.getElementById('btn-copy');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const text = t.transcript
        .map((m) => `[${fmtTime(m.timestamp)}] ${m.author}: ${m.content}`)
        .join('\n');
      navigator.clipboard.writeText(text || 'Kein Transkript').then(() => alert('Transkript kopiert!'));
    });
  }

  const delBtn = document.getElementById('btn-delete');
  if (delBtn) {
    delBtn.addEventListener('click', async () => {
      if (!confirm('Ticket ' + t.id + ' wirklich löschen? Dies kann nicht rückgängig gemacht werden.')) return;
      const r = await fetch('/api/tickets/' + id, { method: 'DELETE' });
      const d = await r.json();
      if (!r.ok) {
        alert('Fehler: ' + (d.error || 'unbekannt'));
        return;
      }
      loadData();
    });
  }
}

function flashList() {
  listEl.classList.remove('flash');
  void listEl.offsetWidth;
  listEl.classList.add('flash');
}

searchEl.addEventListener('input', () => renderList(searchEl.value));

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login';
});

(async function init() {
  const r = await fetch('/api/auth/status');
  const d = await r.json();
  if (!d.authenticated) {
    window.location.href = '/login';
    return;
  }
  await loadData();
})();

function fillSelect(select, items, label, value) {
  select.innerHTML =
    '<option value="">' + label + '</option>' +
    items.map((i) => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('');
  select.value = value || '';
}

async function openSettings() {
  settingsStatus.classList.add('hidden');
  try {
    currentSetup = await fetch('/api/setup').then((r) => r.json());
    if (currentSetup.error) throw new Error(currentSetup.error);
    settingsServer.textContent = 'Server: ' + currentSetup.server;
    fillSelect(settingsRole, currentSetup.roles, '— Keine Rolle —', currentSetup.supportRoleId);
    fillSelect(settingsCategory, currentSetup.categories, '— Keine Kategorie —', currentSetup.ticketCategoryId);
    fillSelect(settingsLog, currentSetup.channels, '— Kein Log-Channel —', currentSetup.logChannelId);
    settingsEmbedTitle.value = currentSetup.welcomeTitle || '';
    settingsEmbedMessage.value = currentSetup.welcomeMessage || '';
    if (currentSetup.welcomeColor) settingsEmbedColor.value = '#' + currentSetup.welcomeColor;
    settingsModal.classList.remove('hidden');
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

document.getElementById('open-settings').addEventListener('click', openSettings);
document.getElementById('close-settings').addEventListener('click', () => settingsModal.classList.add('hidden'));
document.getElementById('settings-backdrop').addEventListener('click', () => settingsModal.classList.add('hidden'));

document.getElementById('save-settings').addEventListener('click', async () => {
  const payload = {
    supportRoleId: settingsRole.value || '',
    ticketCategoryId: settingsCategory.value || '',
    logChannelId: settingsLog.value || '',
    welcomeTitle: settingsEmbedTitle.value.trim(),
    welcomeMessage: settingsEmbedMessage.value.trim(),
    welcomeColor: settingsEmbedColor.value.replace('#', ''),
  };
  settingsStatus.textContent = 'Speichern…';
  settingsStatus.classList.remove('hidden');
  settingsStatus.className = 'settings-status';
  try {
    const r = await fetch('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Fehler beim Speichern');
    currentSetup = d;
    settingsStatus.textContent = '✅ Gespeichert.';
    settingsStatus.classList.add('ok');
  } catch (err) {
    settingsStatus.textContent = '❌ ' + err.message;
    settingsStatus.classList.add('err');
  }
});
