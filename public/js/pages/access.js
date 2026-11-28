import { state, esc, gapi, attempt, confirmDialog, fmtDate, resolveUsers, person } from '../core.js';
import { field, roleSelect, options, readForm, roleTag } from '../ui.js';

const LEVEL = { VIEWER: 'Lesen', EDITOR: 'Bearbeiten', ADMIN: 'Admin (inkl. Berechtigungen)' };

export default {
  async render(el) {
    const draw = async () => {
      const [grants, auditLog] = await Promise.all([gapi('GET', '/access'), gapi('GET', '/audit')]);
      const user = await resolveUsers([...grants.filter((x) => !x.isRole).map((x) => x.targetId), ...auditLog.map((a) => a.userId)]);
      el.innerHTML = `<div class="page-head"><div><h1>Berechtigungen</h1><p>Wer „Server verwalten“ hat, ist automatisch Admin. Hier gibst du weiteren Rollen oder Personen Zugriff auf das Dashboard.</p></div></div>
        <div class="split"><div class="panel flush"><div class="rows">${grants.map((x) => `<div class="row"><div class="grow">${x.isRole ? roleTag(x.targetId) : person(user(x.targetId))}</div><span class="tag ${x.level === 'ADMIN' ? 'bad' : x.level === 'EDITOR' ? 'warn' : ''}">${LEVEL[x.level]}</span><button class="btn danger" data-del="${x.id}">Entziehen</button></div>`).join('') || '<div class="empty">Nur Mitglieder mit „Server verwalten“ haben Zugriff.</div>'}</div></div>
        <form class="panel" data-add><h3>Zugriff gewähren</h3><div class="form-grid" style="margin-top:1rem">
          ${field('Für', `<select name="kind">${options([['role', 'Rolle'], ['user', 'Einzelne Person']], 'role')}</select>`)}
          ${field('Rolle', roleSelect('roleId', null, { none: false }))}
          ${field('Benutzer-ID', '<input name="userId" pattern="\\d{17,20}" placeholder="nur bei Person">')}
          ${field('Stufe', `<select name="level">${options(Object.entries(LEVEL), 'VIEWER')}</select>`)}
        </div><button class="btn primary" style="margin-top:1rem">Zugriff gewähren</button></form></div>
        <div class="section"><div class="section-head"><h2>Änderungsprotokoll</h2><span class="muted small">Letzte 100 Änderungen über das Dashboard</span></div>
        <div class="panel flush"><div class="table-wrap"><table><thead><tr><th>Wann</th><th>Wer</th><th>Aktion</th><th>Details</th></tr></thead><tbody>
        ${auditLog.map((a) => `<tr><td class="muted">${fmtDate(a.createdAt)}</td><td>${person(user(a.userId))}</td><td><span class="cmd">${esc(a.action)}</span></td><td class="muted small" style="max-width:420px;overflow:hidden;text-overflow:ellipsis">${esc(JSON.stringify(a.details))}</td></tr>`).join('') || '<tr><td colspan="4"><div class="empty">Noch keine Änderungen.</div></td></tr>'}
        </tbody></table></div></div></div>`;
      el.querySelector('[data-add]').onsubmit = async (e) => {
        e.preventDefault();
        const d = readForm(e.target);
        const body = d.kind === 'role' ? { targetId: d.roleId, isRole: true, level: d.level } : { targetId: d.userId, isRole: false, level: d.level };
        await attempt(() => gapi('POST', '/access', body), 'Zugriff gewährt');
        draw();
      };
      for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Zugriff entziehen?', 'Entziehen')) { await attempt(() => gapi('DELETE', `/access/${b.dataset.del}`), 'Entzogen'); draw(); } };
    };
    await draw();
  },
};
