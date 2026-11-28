import { state, esc, gapi, attempt, modal, num, fmtDate, resolveUsers, person } from '../core.js';
import { field, channelSelect, options, readForm, toggle, barChart, pager } from '../ui.js';
import { CASE_LABEL } from './overview.js';

const fmtSec = (s) => (s >= 86400 ? `${Math.round(s / 86400)} T` : s >= 3600 ? `${Math.round(s / 3600)} Std` : `${Math.round(s / 60)} Min`);

export default {
  async render(el) {
    const canEdit = state.guild.access !== 'VIEWER';
    let tab = 'cases';
    let page = 0;
    let filter = { type: '', userId: '' };
    const draw = async () => {
      const head = `<div class="page-head"><div><h1>Moderation</h1><p>Jede Aktion – von Hand oder durch AutoMod – wird als nummerierter Fall gespeichert und im Mod-Log gepostet.</p></div></div>
        <div class="tabs">${[['cases', 'Fälle'], ['stats', 'Statistik'], ['config', 'Einstellungen']].map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}</div>`;
      if (tab === 'cases') {
        const q = new URLSearchParams({ page, limit: 25, ...(filter.type ? { type: filter.type } : {}), ...(filter.userId ? { userId: filter.userId } : {}) });
        const data = await gapi('GET', `/moderation/cases?${q}`);
        const user = await resolveUsers(data.rows.flatMap((c) => [c.userId, c.moderatorId]));
        el.innerHTML = `${head}
          <form class="row" data-filter style="padding:0 0 1rem;gap:.6rem"><select name="type" style="max-width:220px"><option value="">Alle Typen</option>${options(Object.entries(CASE_LABEL), filter.type)}</select>
            <input name="userId" placeholder="Benutzer-ID" value="${esc(filter.userId)}" style="max-width:240px"><button class="btn">Filtern</button></form>
          <div class="panel flush"><div class="table-wrap"><table><thead><tr><th>Fall</th><th>Typ</th><th>Benutzer</th><th>Grund</th><th>Moderator</th><th>Datum</th>${canEdit ? '<th></th>' : ''}</tr></thead><tbody>
          ${data.rows.map((c) => `<tr><td><b>#${c.caseNumber}</b></td><td><span class="tag ${['BAN', 'KICK', 'TEMPBAN', 'SOFTBAN'].includes(c.type) ? 'bad' : ['WARN', 'TIMEOUT'].includes(c.type) ? 'warn' : ['UNBAN', 'UNTIMEOUT'].includes(c.type) ? 'ok' : ''}">${CASE_LABEL[c.type]}</span>${c.automod ? ' <span class="tag info">AutoMod</span>' : ''}${c.type === 'WARN' && !c.active ? ' <span class="tag">inaktiv</span>' : ''}</td>
            <td>${person(user(c.userId))}</td><td style="max-width:340px">${esc(c.reason)}${c.durationSec ? `<div class="muted small">Dauer ${fmtSec(c.durationSec)}</div>` : ''}</td>
            <td>${c.automod ? '<span class="muted">AutoMod</span>' : person(user(c.moderatorId))}</td><td class="muted">${fmtDate(c.createdAt)}</td>
            ${canEdit ? `<td><div class="actions"><button class="btn" data-edit="${c.caseNumber}">Bearbeiten</button></div></td>` : ''}</tr>`).join('') || '<tr><td colspan="7"><div class="empty">Keine Fälle gefunden.</div></td></tr>'}
          </tbody></table></div>${pager(page, data.total, 25)}</div>`;
        el.querySelector('[data-filter]').onsubmit = (e) => { e.preventDefault(); filter = readForm(e.target); page = 0; draw(); };
        for (const b of el.querySelectorAll('[data-page]')) b.onclick = () => { page = Number(b.dataset.page); draw(); };
        for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => {
          const c = data.rows.find((x) => String(x.caseNumber) === b.dataset.edit);
          modal({ title: `Fall #${c.caseNumber}`, body: `${field('Grund', `<textarea name="reason" maxlength="1000">${esc(c.reason)}</textarea>`)}${['WARN', 'TEMPBAN', 'TIMEOUT'].includes(c.type) ? toggle('active', c.active, c.type === 'WARN' ? 'Verwarnung zählt (aktiv)' : 'Aktiv') : ''}`,
            onSubmit: async (f) => { await attempt(() => gapi('PATCH', `/moderation/cases/${c.caseNumber}`, readForm(f)), 'Fall aktualisiert'); draw(); return true; } });
        };
      } else if (tab === 'stats') {
        const s = await gapi('GET', '/moderation/stats?days=30');
        const user = await resolveUsers(s.topModerators.map((m) => m.moderatorId));
        const automod = s.perDay.reduce((a, d) => a + d.automod, 0), manual = s.perDay.reduce((a, d) => a + d.manual, 0);
        el.innerHTML = `${head}
          <div class="meter-row"><div class="meter"><b>${num(manual)}</b><span>manuelle Aktionen (30 T)</span></div><div class="meter"><b>${num(automod)}</b><span>AutoMod-Aktionen (30 T)</span></div><div class="meter"><b>${num(s.total)}</b><span>Fälle insgesamt</span></div></div>
          <div class="split section"><div class="panel"><h3>Verlauf</h3><div style="margin-top:1rem">${barChart(s.perDay.map((d) => ({ label: d.date.slice(8, 10), values: [d.manual, d.automod] })), ['#9b8cff', '#5fb4ff'])}</div>
            <div class="legend"><span><i class="dot" style="background:#9b8cff"></i>Manuell</span><span><i class="dot" style="background:#5fb4ff"></i>AutoMod</span></div></div>
          <div><div class="panel"><h3>Nach Typ</h3><div class="rows" style="margin-top:.6rem">${Object.entries(s.byType).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<div class="row" style="padding:.5rem 0"><span class="grow">${CASE_LABEL[t]}</span><b>${n}</b></div>`).join('') || '<p class="muted">Keine Fälle</p>'}</div></div>
          <div class="panel"><h3>Aktivste Moderatoren</h3><div class="rows" style="margin-top:.6rem">${s.topModerators.map((m) => `<div class="row" style="padding:.5rem 0"><span class="grow">${person(user(m.moderatorId))}</span><b>${m.count}</b></div>`).join('') || '<p class="muted">—</p>'}</div></div></div></div>`;
      } else {
        const { config: c } = await gapi('GET', '/modules/moderation/config');
        el.innerHTML = `${head}<form data-cfg>
          <div class="panel"><h3>Protokollierung</h3><div class="form-grid" style="margin-top:1rem">
            ${field('Mod-Log-Kanal', channelSelect('modLogChannelId', c.modLogChannelId), { hint: 'Alle Moderationsfälle' })}
            ${field('Nachrichten-Log', channelSelect('messageLogChannelId', c.messageLogChannelId), { hint: 'Gelöschte und bearbeitete Nachrichten' })}
            ${field('Mitglieder-Log', channelSelect('memberLogChannelId', c.memberLogChannelId), { hint: 'Beitritte und Austritte' })}
            ${field('Verwarnungen verfallen nach (Tagen)', `<input type="number" name="warnExpiryDays" min="0" max="3650" value="${c.warnExpiryDays}">`, { hint: '0 = nie' })}
            <div class="wide">${toggle('dmOnAction', c.dmOnAction, 'Betroffene per Privatnachricht informieren')}</div></div></div>
          <div class="panel"><h3>Automatische Eskalation</h3><p class="hint">Bei genau dieser Anzahl aktiver Verwarnungen greift die Maßnahme.</p>
            <div class="repeat" data-esc style="margin-top:.8rem">${c.escalation.map(escRow).join('')}</div><button type="button" class="btn" data-add-esc style="margin-top:.6rem">Stufe hinzufügen</button></div>
          <div class="panel"><h3>Raid-Schutz</h3><div class="form-grid" style="margin-top:1rem">
            <div class="wide">${toggle('raid.enabled', c.raid.enabled, 'Raid-Erkennung aktiv')}</div>
            ${field('Beitritte', `<input type="number" name="raid.joinThreshold" min="3" max="500" value="${c.raid.joinThreshold}">`)}
            ${field('innerhalb von (Sekunden)', `<input type="number" name="raid.windowSeconds" min="2" max="600" value="${c.raid.windowSeconds}">`)}
            ${field('Maßnahme für neue Mitglieder', `<select name="raid.action">${options([['KICK', 'Kicken'], ['TIMEOUT', 'Timeout'], ['BAN', 'Bannen'], ['NONE', 'Nur melden']], c.raid.action)}</select>`)}
            ${field('Raid-Modus-Dauer (Minuten)', `<input type="number" name="raid.lockdownMinutes" min="1" max="1440" value="${c.raid.lockdownMinutes}">`)}
            ${field('Alarm-Kanal', channelSelect('raid.alertChannelId', c.raid.alertChannelId, { none: '— Mod-Log —' }))}
            <div>${toggle('raid.raiseVerification', c.raid.raiseVerification, 'Verifizierungsstufe vorübergehend erhöhen')}</div></div></div>
          <div class="panel"><h3>Bot- und Konto-Schutz</h3><div class="form-grid" style="margin-top:1rem">
            <div class="wide">${toggle('antiBot.enabled', c.antiBot.enabled, 'Nicht freigegebene Bots automatisch entfernen')}</div>
            ${field('Freigegebene Bot-IDs', `<textarea name="antiBot.allowedBotIds" data-lines placeholder="Eine ID pro Zeile">${esc(c.antiBot.allowedBotIds.join('\n'))}</textarea>`)}
            ${field('Mindestalter des Kontos (Tage)', `<input type="number" name="antiBot.minAccountAgeDays" min="0" max="365" value="${c.antiBot.minAccountAgeDays}">`, { hint: '0 = aus. Jüngere Konten werden gekickt' })}
            ${field('Maßnahme für fremde Bots', `<select name="antiBot.action">${options([['KICK', 'Kicken'], ['BAN', 'Bannen']], c.antiBot.action)}</select>`)}</div></div>
          ${canEdit ? '<div style="margin-top:1.2rem"><button class="btn primary">Einstellungen speichern</button></div>' : ''}</form>`;
        const f = el.querySelector('[data-cfg]');
        f.querySelector('[data-add-esc]').onclick = () => f.querySelector('[data-esc]').insertAdjacentHTML('beforeend', escRow({ warns: 3, action: 'TIMEOUT', durationSec: 3600 }));
        f.addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('.repeat-item').remove(); });
        f.onsubmit = async (e) => {
          e.preventDefault();
          const d = readForm(f);
          d.escalation = [...f.querySelectorAll('[data-esc] .repeat-item')].map((r) => ({ warns: Number(r.querySelector('[data-w]').value), action: r.querySelector('[data-a]').value, durationSec: Number(r.querySelector('[data-d]').value) * 60 }));
          await attempt(() => gapi('PATCH', '/modules/moderation/config', d), 'Einstellungen gespeichert');
        };
      }
      for (const b of el.querySelectorAll('[data-tab]')) b.onclick = () => { tab = b.dataset.tab; page = 0; draw(); };
    };
    state.liveHandlers.add((m) => { if (m.type === 'moderation:case' && tab === 'cases' && page === 0) draw(); });
    await draw();
  },
};

function escRow(s) {
  return `<div class="repeat-item">${field('Verwarnungen', `<input type="number" data-w min="1" max="100" value="${s.warns}">`)}
    ${field('Maßnahme', `<select data-a>${options([['TIMEOUT', 'Timeout'], ['KICK', 'Kick'], ['BAN', 'Bann']], s.action)}</select>`)}
    ${field('Timeout-Dauer (Minuten)', `<input type="number" data-d min="0" max="40320" value="${Math.round((s.durationSec || 0) / 60)}">`)}
    <button type="button" class="btn danger" data-rm>Entfernen</button></div>`;
}
