import { state, esc, gapi, attempt, modal, confirmDialog, fmtDate } from '../core.js';
import { field, channelSelect, roleSelect, options, readForm, toggle, roleTag, channelName, picker, bindPickers } from '../ui.js';

const MATCH = [['CONTAINS', 'Enthält'], ['EXACT', 'Exakt'], ['STARTS_WITH', 'Beginnt mit'], ['ENDS_WITH', 'Endet mit'], ['REGEX', 'Regex']];
const TRIGGERS = [['MEMBER_JOIN', 'Mitglied tritt bei'], ['MEMBER_LEAVE', 'Mitglied verlässt den Server'], ['MESSAGE', 'Nachricht wird gesendet'], ['LEVEL_UP', 'Level-Up'], ['REACTION_ADD', 'Reaktion hinzugefügt']];
const CONDITIONS = {
  HAS_ROLE: ['Hat Rolle', 'role'], NOT_HAS_ROLE: ['Hat Rolle nicht', 'role'], IN_CHANNEL: ['In Kanal', 'channel'],
  ACCOUNT_AGE_DAYS_MIN: ['Konto mind. X Tage alt', 'days'], MESSAGE_CONTAINS: ['Nachricht enthält', 'text'], MESSAGE_REGEX: ['Nachricht passt auf Regex', 'pattern'],
  LEVEL_AT_LEAST: ['Level mind.', 'level'], EMOJI_IS: ['Emoji ist', 'emoji'], IS_BOT: ['Ist ein Bot', 'bool'],
};
const ACTIONS = {
  SEND_MESSAGE: ['Nachricht senden', 'message'], SEND_DM: ['Privatnachricht senden', 'dm'], ADD_ROLE: ['Rolle geben', 'role'],
  REMOVE_ROLE: ['Rolle entfernen', 'role'], REACT: ['Mit Emoji reagieren', 'emoji'], DELETE_MESSAGE: ['Nachricht löschen', 'none'],
};

function condInputs(type, c = {}) {
  const kind = CONDITIONS[type][1];
  if (kind === 'role') return field('Rolle', roleSelect('', c.roleId, { none: false }).replace('<select name=""', '<select data-k="roleId"'));
  if (kind === 'channel') return field('Kanal', channelSelect('', c.channelIds?.[0], { none: false }).replace('<select name=""', '<select data-k="channelIds" data-arr'));
  if (kind === 'days') return field('Tage', `<input type="number" data-k="days" data-num min="0" value="${c.days ?? 7}">`);
  if (kind === 'level') return field('Level', `<input type="number" data-k="level" data-num min="0" value="${c.level ?? 5}">`);
  if (kind === 'bool') return `<div>${toggle('', c.value ?? false, 'Ja').replace('name=""', 'data-k="value" data-bool')}</div>`;
  return field(kind === 'emoji' ? 'Emoji' : kind === 'pattern' ? 'Regex' : 'Text', `<input data-k="${kind}" maxlength="200" value="${esc(c[kind] ?? '')}">`);
}
function actionInputs(type, a = {}) {
  const kind = ACTIONS[type][1];
  if (kind === 'role') return field('Rolle', roleSelect('', a.roleId, { none: false, assignable: true }).replace('<select name=""', '<select data-k="roleId"'));
  if (kind === 'emoji') return field('Emoji', `<input data-k="emoji" value="${esc(a.emoji ?? '')}">`);
  if (kind === 'none') return '<span class="muted small">Keine weiteren Angaben</span>';
  return `${kind === 'message' ? field('Kanal', channelSelect('', a.channelId, { none: '— auslösender Kanal —' }).replace('<select name=""', '<select data-k="channelId" data-null')) : ''}
    ${field('Text', `<input data-k="content" maxlength="2000" value="${esc(a.content ?? '')}" placeholder="{user} {user.name} {server} {level}">`)}`;
}
const condRow = (c = { type: 'HAS_ROLE' }) => `<div class="repeat-item" data-cond>${field('Bedingung', `<select data-type>${options(Object.entries(CONDITIONS).map(([k, v]) => [k, v[0]]), c.type)}</select>`)}<div data-in style="display:contents">${condInputs(c.type, c)}</div><button type="button" class="btn danger" data-rm>Entfernen</button></div>`;
const actRow = (a = { type: 'SEND_MESSAGE' }) => `<div class="repeat-item" data-act>${field('Aktion', `<select data-type>${options(Object.entries(ACTIONS).map(([k, v]) => [k, v[0]]), a.type)}</select>`)}<div data-in style="display:contents">${actionInputs(a.type, a)}</div><button type="button" class="btn danger" data-rm>Entfernen</button></div>`;

function readRow(row) {
  const out = { type: row.querySelector('[data-type]').value };
  for (const i of row.querySelectorAll('[data-k]')) {
    let v = i.type === 'checkbox' ? i.checked : i.value;
    if ('num' in i.dataset) v = Number(v);
    if ('arr' in i.dataset) v = [v];
    if ('null' in i.dataset && v === '') v = null;
    out[i.dataset.k] = v;
  }
  if (out.type === 'SEND_MESSAGE') out.embed = false;
  return out;
}

export default {
  async render(el) {
    const canEdit = state.guild.access !== 'VIEWER';
    let tab = 'greet';
    const draw = async () => {
      const head = `<div class="page-head"><div><h1>Automatisierung</h1><p>Begrüßungen, eigene Slash-Befehle, Antworten auf Stichworte, geplante Nachrichten und Wenn-Dann-Abläufe.</p></div></div>
        <div class="tabs">${[['greet', 'Begrüßung'], ['commands', 'Eigene Befehle'], ['triggers', 'Trigger'], ['scheduled', 'Geplant'], ['workflows', 'Workflows']].map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}</div>`;
      if (tab === 'greet') {
        const { config: c } = await gapi('GET', '/modules/automation/config');
        el.innerHTML = `${head}<form data-cfg><div class="split"><div class="panel"><h3>Begrüßung</h3><div class="form-grid" style="margin-top:1rem">
          <div class="wide">${toggle('welcome.enabled', c.welcome.enabled, 'Neue Mitglieder begrüßen')}</div>
          ${field('Kanal', channelSelect('welcome.channelId', c.welcome.channelId), { wide: true })}
          ${field('Nachricht', `<textarea name="welcome.message" maxlength="2000">${esc(c.welcome.message)}</textarea>`, { wide: true, hint: '{user} {user.name} {user.tag} {server} {membercount}' })}
          <div>${toggle('welcome.embed', c.welcome.embed, 'Als Embed')}</div><div>${toggle('welcome.dm', c.welcome.dm, 'Zusätzlich per DM')}</div>
          ${field('Privatnachricht', `<textarea name="welcome.dmMessage" maxlength="2000">${esc(c.welcome.dmMessage)}</textarea>`, { wide: true })}</div></div>
          <div class="panel"><h3>Abschied</h3><div class="form-grid" style="margin-top:1rem">
          <div class="wide">${toggle('goodbye.enabled', c.goodbye.enabled, 'Abschiedsnachricht senden')}</div>
          ${field('Kanal', channelSelect('goodbye.channelId', c.goodbye.channelId), { wide: true })}
          ${field('Nachricht', `<textarea name="goodbye.message" maxlength="2000">${esc(c.goodbye.message)}</textarea>`, { wide: true })}
          <div>${toggle('goodbye.embed', c.goodbye.embed, 'Als Embed')}</div></div></div></div>
          ${canEdit ? '<div style="margin-top:1.2rem"><button class="btn primary">Speichern</button></div>' : ''}</form>`;
        el.querySelector('[data-cfg]').onsubmit = async (e) => { e.preventDefault(); await attempt(() => gapi('PATCH', '/modules/automation/config', readForm(e.target)), 'Gespeichert'); };
      } else if (tab === 'commands') {
        const list = await gapi('GET', '/automation/commands');
        el.innerHTML = `${head}<div class="section-head"><p class="muted">Eigene Befehle erscheinen nach dem Speichern sofort als Slash-Command auf diesem Server.</p>${canEdit ? '<button class="btn primary" data-new>Befehl erstellen</button>' : ''}</div>
          <div class="panel flush"><div class="rows">${list.map((c) => `<div class="row"><span class="cmd" style="font-size:.85rem">/${esc(c.name)}</span><div class="grow"><div>${esc(c.description)}</div><div class="muted small">${esc(c.response.slice(0, 120))}</div></div><span class="muted small">${c.uses}× genutzt</span>${canEdit ? `<div class="actions"><button class="btn" data-edit="${c.id}">Bearbeiten</button><button class="btn danger" data-del="${c.id}">Löschen</button></div>` : ''}</div>`).join('') || '<div class="empty">Noch keine eigenen Befehle.</div>'}</div></div>`;
        const open = (c) => modal({ title: c ? `/${c.name} bearbeiten` : 'Eigener Befehl', wide: true, body: `<div class="form-grid">
          ${field('Name', `<input name="name" required pattern="[a-z0-9_-]{1,32}" value="${esc(c?.name ?? '')}" ${c ? 'readonly' : ''}>`, { hint: 'Kleinbuchstaben, Zahlen, _ und -' })}
          ${field('Beschreibung', `<input name="description" required maxlength="100" value="${esc(c?.description ?? '')}">`)}
          ${field('Antwort', `<textarea name="response" required maxlength="2000">${esc(c?.response ?? '')}</textarea>`, { wide: true, hint: '{user} {user.name} {server} {channel} {membercount} {uses}' })}
          ${field('Nur mit Rolle', roleSelect('requiredRoleId', c?.requiredRoleId, { none: '— alle —' }))}${field('Vergibt Rolle', roleSelect('addRoleId', c?.addRoleId, { assignable: true }))}
          <div>${toggle('embed', c?.embed, 'Als Embed')}</div><div>${toggle('ephemeral', c?.ephemeral, 'Nur für Ausführenden sichtbar')}</div></div>`,
          onSubmit: async (f) => { await attempt(() => gapi('POST', '/automation/commands', readForm(f)), 'Befehl gespeichert und registriert'); draw(); return true; } });
        el.querySelector('[data-new]')?.addEventListener('click', () => open(null));
        for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => open(list.find((c) => c.id === b.dataset.edit));
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Befehl löschen?')) { await attempt(() => gapi('DELETE', `/automation/commands/${b.dataset.del}`), 'Gelöscht'); draw(); } };
      } else if (tab === 'triggers') {
        const list = await gapi('GET', '/automation/triggers');
        el.innerHTML = `${head}<div class="section-head"><p class="muted">Reagiert automatisch, wenn eine Nachricht ein Stichwort enthält.</p>${canEdit ? '<button class="btn primary" data-new>Trigger erstellen</button>' : ''}</div>
          <div class="panel flush"><div class="rows">${list.map((t) => `<div class="row"><span class="lamp ${t.enabled ? 'on' : 'off'}"></span><span class="tag">${MATCH.find((m) => m[0] === t.matchType)[1]}</span><div class="grow"><b>${esc(t.pattern)}</b><div class="muted small">${[t.response && `Antwort: ${esc(t.response.slice(0, 80))}`, t.reactEmoji && `Reaktion ${esc(t.reactEmoji)}`, t.addRoleId && `Rolle ${esc(state.guild.roles.find((r) => r.id === t.addRoleId)?.name ?? '')}`, t.deleteMessage && 'löscht Nachricht'].filter(Boolean).join(' · ')}</div></div>${canEdit ? `<div class="actions"><button class="btn" data-edit="${t.id}">Bearbeiten</button><button class="btn danger" data-del="${t.id}">Löschen</button></div>` : ''}</div>`).join('') || '<div class="empty">Keine Trigger.</div>'}</div></div>`;
        const open = (t) => modal({ title: t ? 'Trigger bearbeiten' : 'Trigger erstellen', wide: true, bind: bindPickers, body: `<div class="form-grid">
          ${field('Muster', `<input name="pattern" required maxlength="200" value="${esc(t?.pattern ?? '')}">`)}${field('Vergleich', `<select name="matchType">${options(MATCH, t?.matchType ?? 'CONTAINS')}</select>`)}
          ${field('Antwort', `<textarea name="response" data-nullable maxlength="2000">${esc(t?.response ?? '')}</textarea>`, { wide: true })}
          ${field('Reaktion', `<input name="reactEmoji" data-nullable value="${esc(t?.reactEmoji ?? '')}">`)}${field('Rolle vergeben', roleSelect('addRoleId', t?.addRoleId, { assignable: true }))}
          ${field('Cooldown pro Kanal (Sekunden)', `<input type="number" name="cooldownSeconds" min="0" max="86400" value="${t?.cooldownSeconds ?? 10}">`)}
          <div style="display:grid;gap:.5rem">${toggle('deleteMessage', t?.deleteMessage, 'Auslösende Nachricht löschen')}${toggle('caseSensitive', t?.caseSensitive, 'Groß-/Kleinschreibung beachten')}${toggle('enabled', t?.enabled ?? true, 'Aktiv')}</div>
          ${field('Nur in Kanälen (leer = überall)', picker('channelIds', 'channel', t?.channelIds ?? []), { wide: true })}</div>`,
          onSubmit: async (f) => { const d = readForm(f); await attempt(() => (t ? gapi('PUT', `/automation/triggers/${t.id}`, d) : gapi('POST', '/automation/triggers', d)), 'Trigger gespeichert'); draw(); return true; } });
        el.querySelector('[data-new]')?.addEventListener('click', () => open(null));
        for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => open(list.find((x) => x.id === b.dataset.edit));
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Trigger löschen?')) { await attempt(() => gapi('DELETE', `/automation/triggers/${b.dataset.del}`), 'Gelöscht'); draw(); } };
      } else if (tab === 'scheduled') {
        const list = await gapi('GET', '/automation/scheduled');
        el.innerHTML = `${head}<div class="section-head"><p class="muted">Ankündigungen und wiederkehrende Nachrichten (z. B. tägliche Erinnerungen).</p>${canEdit ? '<button class="btn primary" data-new>Nachricht planen</button>' : ''}</div>
          <div class="panel flush"><div class="rows">${list.map((m) => `<div class="row"><span class="lamp ${m.enabled ? 'on' : 'off'}"></span><div class="grow"><b>${esc(channelName(m.channelId))}</b> <span class="tag">${m.intervalMinutes ? `alle ${m.intervalMinutes >= 1440 ? `${m.intervalMinutes / 1440} T` : m.intervalMinutes >= 60 ? `${m.intervalMinutes / 60} Std` : `${m.intervalMinutes} Min`}` : 'einmalig'}</span><div class="muted small">${esc(m.content.slice(0, 140))}</div></div><span class="muted small">${m.enabled ? `nächster Lauf ${fmtDate(m.nextRunAt)}` : 'erledigt/aus'}</span>${canEdit ? `<div class="actions"><button class="btn" data-edit="${m.id}">Bearbeiten</button><button class="btn danger" data-del="${m.id}">Löschen</button></div>` : ''}</div>`).join('') || '<div class="empty">Nichts geplant.</div>'}</div></div>`;
        const toLocal = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
        const open = (m) => modal({ title: m ? 'Geplante Nachricht' : 'Nachricht planen', wide: true, body: `<div class="form-grid">
          ${field('Kanal', channelSelect('channelId', m?.channelId, { none: false }))}${field('Erster Termin (deine Ortszeit)', `<input type="datetime-local" name="nextRunAt" required value="${toLocal(m?.nextRunAt ?? Date.now() + 3600_000)}">`)}
          ${field('Intervall (Minuten)', `<input type="number" name="intervalMinutes" min="0" value="${m?.intervalMinutes ?? 0}">`, { hint: '0 = einmalig · 60 = stündlich · 1440 = täglich · 10080 = wöchentlich' })}
          <div style="display:grid;gap:.5rem">${toggle('embed', m?.embed, 'Als Embed')}${toggle('enabled', m?.enabled ?? true, 'Aktiv')}</div>
          ${field('Text', `<textarea name="content" required maxlength="2000">${esc(m?.content ?? '')}</textarea>`, { wide: true, hint: '{server} {membercount}' })}</div>`,
          onSubmit: async (f) => { const d = readForm(f); d.nextRunAt = new Date(d.nextRunAt).toISOString(); await attempt(() => (m ? gapi('PUT', `/automation/scheduled/${m.id}`, d) : gapi('POST', '/automation/scheduled', d)), 'Geplant'); draw(); return true; } });
        el.querySelector('[data-new]')?.addEventListener('click', () => open(null));
        for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => open(list.find((x) => x.id === b.dataset.edit));
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Geplante Nachricht löschen?')) { await attempt(() => gapi('DELETE', `/automation/scheduled/${b.dataset.del}`), 'Gelöscht'); draw(); } };
      } else {
        const list = await gapi('GET', '/automation/workflows');
        el.innerHTML = `${head}<div class="section-head"><p class="muted">Wenn ein Auslöser eintritt und alle Bedingungen erfüllt sind, führt der Bot die Aktionen der Reihe nach aus.</p>${canEdit ? '<button class="btn primary" data-new>Workflow erstellen</button>' : ''}</div>
          <div class="switchboard">${list.map((w) => `<div class="strip"><span class="lamp ${w.enabled ? 'on' : 'off'}"></span><div><div class="name">${esc(w.name)}</div><div class="desc">Wenn ${esc(TRIGGERS.find((t) => t[0] === w.trigger)?.[1] ?? w.trigger)}${w.conditions.length ? ` und ${w.conditions.map((c) => CONDITIONS[c.type]?.[0]).join(', ')}` : ''} → ${w.actions.map((a) => ACTIONS[a.type]?.[0]).join(', ')}</div><div class="meta"><span class="cmd">${w.runs}× ausgeführt</span></div></div>
            ${canEdit ? `<div style="display:flex;gap:.4rem"><button class="btn" data-edit="${w.id}">Bearbeiten</button><button class="btn danger" data-del="${w.id}">Löschen</button></div>` : ''}</div>`).join('') || '<div class="empty"><p>Beispiel: Wenn ein Mitglied beitritt und das Konto jünger als 7 Tage ist → Rolle „Neuling“ geben.</p></div>'}</div>`;
        const open = (w) => modal({ title: w ? 'Workflow bearbeiten' : 'Workflow erstellen', wide: true, body: `<div class="form-grid">
          ${field('Name', `<input name="name" required maxlength="80" value="${esc(w?.name ?? '')}">`)}${field('Wenn …', `<select name="trigger">${options(TRIGGERS, w?.trigger ?? 'MEMBER_JOIN')}</select>`)}
          <div>${toggle('enabled', w?.enabled ?? true, 'Aktiv')}</div>
          <div class="wide"><h3>Bedingungen (alle müssen zutreffen)</h3><div class="repeat" data-conds style="margin-top:.6rem">${(w?.conditions ?? []).map(condRow).join('')}</div><button type="button" class="btn" data-add-cond style="margin-top:.6rem">Bedingung hinzufügen</button></div>
          <div class="wide"><h3>Dann …</h3><div class="repeat" data-acts style="margin-top:.6rem">${(w?.actions?.length ? w.actions : [{ type: 'SEND_MESSAGE' }]).map(actRow).join('')}</div><button type="button" class="btn" data-add-act style="margin-top:.6rem">Aktion hinzufügen</button></div></div>`,
          bind: (f) => {
            f.querySelector('[data-add-cond]').onclick = () => f.querySelector('[data-conds]').insertAdjacentHTML('beforeend', condRow());
            f.querySelector('[data-add-act]').onclick = () => f.querySelector('[data-acts]').insertAdjacentHTML('beforeend', actRow());
            f.addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('.repeat-item').remove(); });
            f.addEventListener('change', (e) => {
              if (!e.target.matches('[data-type]')) return;
              const row = e.target.closest('.repeat-item');
              row.querySelector('[data-in]').innerHTML = 'cond' in row.dataset ? condInputs(e.target.value) : actionInputs(e.target.value);
            });
          },
          onSubmit: async (f) => {
            const d = readForm(f);
            d.conditions = [...f.querySelectorAll('[data-cond]')].map(readRow);
            d.actions = [...f.querySelectorAll('[data-act]')].map(readRow);
            await attempt(() => (w ? gapi('PUT', `/automation/workflows/${w.id}`, d) : gapi('POST', '/automation/workflows', d)), 'Workflow gespeichert');
            draw();
            return true;
          } });
        el.querySelector('[data-new]')?.addEventListener('click', () => open(null));
        for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => open(list.find((x) => x.id === b.dataset.edit));
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Workflow löschen?')) { await attempt(() => gapi('DELETE', `/automation/workflows/${b.dataset.del}`), 'Gelöscht'); draw(); } };
      }
      for (const b of el.querySelectorAll('[data-tab]')) b.onclick = () => { tab = b.dataset.tab; draw(); };
    };
    await draw();
  },
};
