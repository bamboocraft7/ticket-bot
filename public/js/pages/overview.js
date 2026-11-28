import { state, esc, gapi, attempt, num, relTime, resolveUsers, person } from '../core.js';
import { barChart } from '../ui.js';
import { refreshGuildMeta } from '../app.js';

const CASE_LABEL = { WARN: 'Verwarnung', TIMEOUT: 'Timeout', UNTIMEOUT: 'Timeout aufgehoben', KICK: 'Kick', BAN: 'Bann', SOFTBAN: 'Softban', TEMPBAN: 'Temp-Bann', UNBAN: 'Entbannt', PURGE: 'Gelöscht', NOTE: 'Notiz', AUTOMOD: 'AutoMod' };
export { CASE_LABEL };

export default {
  async render(el) {
    const g = state.guild;
    const [stats, mod] = await Promise.all([gapi('GET', '/stats'), gapi('GET', '/moderation/stats?days=14').catch(() => null)]);
    const user = await resolveUsers(stats.recentCases.map((c) => c.userId));
    const canEdit = g.access !== 'VIEWER';
    const health = (name) => state.status?.modules?.find((m) => m.name === name);
    el.innerHTML = `
      <div class="page-head"><div><h1>${esc(g.name)}</h1><p>${num(g.memberCount)} Mitglieder · Zeitzone ${esc(g.timezone)}</p></div></div>
      <div class="meter-row">
        <div class="meter"><b>${num(stats.activeMembers)}</b><span>Mitglieder mit XP</span></div>
        <div class="meter"><b>${num(stats.totalMessages)}</b><span>gezählte Nachrichten</span></div>
        <div class="meter"><b>${num(stats.upcomingEvents)}</b><span>kommende Events</span></div>
        <div class="meter"><b>${num(stats.casesLast30d)}</b><span>Mod-Fälle (30 Tage)</span></div>
        <div class="meter"><b>${num(stats.matchesLast30d)}</b><span>Matches (30 Tage)</span></div>
      </div>
      <div class="split section">
        <div>
          <div class="section-head"><h2>Module</h2><span class="muted small">${canEdit ? 'Schalte Module für diesen Server an oder aus.' : 'Nur Lesezugriff'}</span></div>
          <div class="switchboard">${g.modules.map((m) => {
            const h = health(m.name);
            const lamp = !m.enabled ? 'off' : h?.degraded ? 'degraded' : 'on';
            return `<div class="strip"><span class="lamp ${lamp}" title="${h?.degraded ? 'vorübergehend gedrosselt' : m.enabled ? 'aktiv' : 'aus'}"></span>
              <div><div class="name">${esc(m.displayName)}</div><div class="desc">${esc(m.description)}</div>
              <div class="meta">${m.commands.slice(0, 8).map((c) => `<span class="cmd">/${esc(c)}</span>`).join('')}${m.commands.length > 8 ? `<span class="cmd">+${m.commands.length - 8}</span>` : ''}</div></div>
              ${m.toggleable ? `<span class="switch"><input type="checkbox" data-module="${m.name}" ${m.enabled ? 'checked' : ''} ${canEdit ? '' : 'disabled'} aria-label="${esc(m.displayName)} aktivieren"><span class="track"></span></span>` : '<span class="tag">immer an</span>'}
            </div>`;
          }).join('')}</div>
        </div>
        <div>
          <div class="section-head"><h2>Moderation, 14 Tage</h2></div>
          <div class="panel">${mod ? barChart(mod.perDay.map((d) => ({ label: d.date.slice(8, 10) + '.' + d.date.slice(5, 7), values: [d.manual, d.automod] })), ['#9b8cff', '#5fb4ff']) : '<p class="muted">Keine Daten</p>'}
            <div class="legend"><span><i class="dot" style="background:#9b8cff"></i>Manuell</span><span><i class="dot" style="background:#5fb4ff"></i>AutoMod</span></div></div>
          <div class="section-head" style="margin-top:1.4rem"><h3>Letzte Moderationsfälle</h3><a href="#/guild/${g.id}/moderation" class="small">Alle Fälle</a></div>
          <div class="panel flush"><div class="rows">${stats.recentCases.length ? stats.recentCases.map((c) => `<div class="row"><span class="tag ${c.type === 'BAN' || c.type === 'KICK' || c.type === 'TEMPBAN' ? 'bad' : c.type === 'WARN' || c.type === 'TIMEOUT' ? 'warn' : ''}">#${c.caseNumber} ${CASE_LABEL[c.type]}</span><div class="grow" style="min-width:0">${person(user(c.userId))}<div class="muted small">${esc(c.reason.slice(0, 90))} · ${relTime(c.createdAt)}</div></div></div>`).join('') : '<div class="empty">Noch keine Fälle – ruhig hier.</div>'}</div></div>
        </div>
      </div>`;
    for (const input of el.querySelectorAll('[data-module]')) {
      input.addEventListener('change', async () => {
        const name = input.dataset.module;
        try {
          await attempt(() => gapi('PUT', `/modules/${name}`, { enabled: input.checked }), `${g.modules.find((m) => m.name === name).displayName} ${input.checked ? 'aktiviert' : 'deaktiviert'}`);
          g.modules.find((m) => m.name === name).enabled = input.checked;
          input.closest('.strip').querySelector('.lamp').className = `lamp ${input.checked ? 'on' : 'off'}`;
          refreshGuildMeta();
        } catch { input.checked = !input.checked; }
      });
    }
  },
};
