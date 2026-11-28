import { state, esc, gapi, attempt, modal, confirmDialog, fmtDate, relTime } from '../core.js';
import { field, channelSelect, roleSelect, options, readForm } from '../ui.js';

const REC = [['NONE', 'Einmalig'], ['DAILY', 'Täglich'], ['WEEKLY', 'Wöchentlich'], ['BIWEEKLY', 'Alle 2 Wochen'], ['MONTHLY', 'Monatlich']];

/** Datum in einer Zeitzone als Wert für <input type=datetime-local> */
function localInput(date, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
/** Wandelt "YYYY-MM-DDTHH:mm" in Zeitzone tz in ein Date um. */
function fromLocalInput(value, tz) {
  const guess = new Date(`${value}:00Z`);
  const shown = localInput(guess, tz);
  const diff = new Date(`${shown}:00Z`).getTime() - guess.getTime();
  return new Date(guess.getTime() - diff);
}

function form(ev) {
  const g = state.guild;
  const tz = ev?.timezone || g.timezone;
  const start = ev ? new Date(ev.startsAt) : new Date(Date.now() + 86400_000);
  return `<div class="form-grid">
    ${field('Titel', `<input name="title" required maxlength="200" value="${esc(ev?.title)}">`, { wide: true })}
    ${field('Beschreibung', `<textarea name="description" maxlength="3000">${esc(ev?.description)}</textarea>`, { wide: true })}
    ${field('Start', `<input type="datetime-local" name="start" required value="${localInput(start, tz)}">`)}
    ${field('Zeitzone', `<input name="timezone" list="tzlist" value="${esc(tz)}"><datalist id="tzlist">${Intl.supportedValuesOf('timeZone').map((z) => `<option value="${z}">`).join('')}</datalist>`)}
    ${field('Dauer (Minuten)', `<input type="number" name="durationMinutes" min="5" max="10080" value="${ev?.durationMinutes ?? 60}">`)}
    ${field('Max. Teilnehmer', `<input type="number" name="maxParticipants" min="1" max="1000" value="${ev?.maxParticipants ?? ''}" placeholder="unbegrenzt">`)}
    ${field('Kanal', channelSelect('channelId', ev?.channelId, { none: false }))}
    ${field('Rolle erwähnen', roleSelect('mentionRoleId', ev?.mentionRoleId))}
    ${field('Wiederholung', `<select name="recurrence">${options(REC, ev?.recurrence ?? 'NONE')}</select>`)}
    ${field('Erinnerungen (Minuten vorher)', `<input name="remindMinutes" data-list value="${(ev?.remindMinutes ?? [60, 15]).join(', ')}">`, { hint: 'z. B. 1440, 60, 15' })}
    ${field('Bild-URL', `<input name="imageUrl" data-nullable type="url" placeholder="https://…" value="${esc(ev?.imageUrl)}">`, { wide: true })}
  </div>`;
}

function payload(f) {
  const d = readForm(f);
  const body = { ...d, startsAt: fromLocalInput(d.start, d.timezone).toISOString() };
  delete body.start;
  if (!body.maxParticipants) body.maxParticipants = null;
  return body;
}

export default {
  async render(el) {
    const g = state.guild;
    const canEdit = g.access !== 'VIEWER';
    let scope = 'upcoming';
    const draw = async () => {
      const list = await gapi('GET', `/events?scope=${scope}`);
      el.innerHTML = `
        <div class="page-head"><div><h1>Events</h1><p>Plane Termine mit Zu- und Absagen. Erinnerungen gehen automatisch raus, volle Events füllen eine Warteliste.</p></div>
          ${canEdit ? '<button class="btn primary" data-new>Event erstellen</button>' : ''}</div>
        <div class="tabs"><button data-scope="upcoming" class="${scope === 'upcoming' ? 'active' : ''}">Kommend</button><button data-scope="past" class="${scope === 'past' ? 'active' : ''}">Vergangen</button></div>
        <div class="panel flush"><div class="rows">${list.length ? list.map((ev) => {
          const going = ev.participants.filter((p) => p.status === 'GOING').length;
          const maybe = ev.participants.filter((p) => p.status === 'MAYBE').length;
          const wait = ev.participants.filter((p) => p.status === 'WAITLIST').length;
          const full = ev.maxParticipants && going >= ev.maxParticipants;
          return `<div class="row"><div class="grow"><div class="title">${esc(ev.title)} ${ev.cancelled ? '<span class="tag bad">abgesagt</span>' : ev.closed ? '<span class="tag">beendet</span>' : ''} ${ev.recurrence !== 'NONE' ? `<span class="tag signal">${REC.find((r) => r[0] === ev.recurrence)[1]}</span>` : ''}</div>
            <div class="muted small">${fmtDate(ev.startsAt)} (${relTime(ev.startsAt)}) · #${esc(g.channels.find((c) => c.id === ev.channelId)?.name ?? '?')}</div></div>
            <div style="min-width:160px"><div class="small"><b>${going}</b>${ev.maxParticipants ? ` / ${ev.maxParticipants}` : ''} Zusagen · ${maybe} vielleicht${wait ? ` · ${wait} warten` : ''}</div>
            ${ev.maxParticipants ? `<div class="bar" style="margin-top:.35rem"><i style="width:${Math.min(100, (going / ev.maxParticipants) * 100)}%;${full ? 'background:var(--warn)' : ''}"></i></div>` : ''}</div>
            ${canEdit ? `<div class="actions"><button class="btn" data-edit="${ev.id}">Bearbeiten</button>${!ev.cancelled && !ev.closed ? `<button class="btn" data-cancel="${ev.id}">Absagen</button>` : ''}<button class="btn danger" data-del="${ev.id}">Löschen</button></div>` : ''}
          </div>`;
        }).join('') : `<div class="empty"><p>${scope === 'upcoming' ? 'Keine Events geplant.' : 'Noch keine vergangenen Events.'}</p>${canEdit && scope === 'upcoming' ? '<button class="btn primary" data-new>Erstes Event erstellen</button>' : ''}</div>`}</div></div>`;
      for (const b of el.querySelectorAll('[data-scope]')) b.onclick = () => { scope = b.dataset.scope; draw(); };
      for (const b of el.querySelectorAll('[data-new]')) b.onclick = () => modal({ title: 'Event erstellen', body: form(null), submit: 'Erstellen', wide: true,
        onSubmit: async (f) => { await attempt(() => gapi('POST', '/events', payload(f)), 'Event erstellt und gepostet'); draw(); return true; } });
      for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => {
        const ev = list.find((x) => x.id === b.dataset.edit);
        modal({ title: 'Event bearbeiten', body: form(ev), wide: true, onSubmit: async (f) => { await attempt(() => gapi('PATCH', `/events/${ev.id}`, payload(f)), 'Gespeichert'); draw(); return true; } });
      };
      for (const b of el.querySelectorAll('[data-cancel]')) b.onclick = async () => {
        if (await confirmDialog('Event absagen? Die Nachricht bleibt sichtbar und wird als abgesagt markiert.', 'Absagen')) { await attempt(() => gapi('PATCH', `/events/${b.dataset.cancel}`, { cancelled: true }), 'Abgesagt'); draw(); }
      };
      for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => {
        if (await confirmDialog('Event und Discord-Nachricht endgültig löschen?')) { await attempt(() => gapi('DELETE', `/events/${b.dataset.del}`), 'Gelöscht'); draw(); }
      };
    };
    state.liveHandlers.add((m) => { if (m.type.startsWith('events:')) draw(); });
    await draw();
  },
};
