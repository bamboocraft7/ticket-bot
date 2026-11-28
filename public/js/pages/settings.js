import { state, esc, gapi, attempt } from '../core.js';
import { field, channelSelect, roleSelect, readForm, toggle } from '../ui.js';

export default {
  async render(el) {
    const g = state.guild;
    const canEdit = g.access !== 'VIEWER';
    const [ev, sb, ro] = await Promise.all(['events', 'scoreboards', 'roles'].map((m) => gapi('GET', `/modules/${m}/config`)));
    el.innerHTML = `<div class="page-head"><div><h1>Einstellungen</h1><p>Allgemeine Servereinstellungen und Optionen für Events, Scoreboards und Rollen.</p></div></div>
      <form class="panel" data-guild><h3>Server</h3><div class="form-grid" style="margin-top:1rem">
        ${field('Standard-Zeitzone', `<input name="timezone" list="tzlist2" value="${esc(g.timezone)}"><datalist id="tzlist2">${Intl.supportedValuesOf('timeZone').map((z) => `<option value="${z}">`).join('')}</datalist>`, { hint: 'Für Event-Eingaben. Mitglieder können mit /zeitzone eine eigene setzen.' })}
      </div>${g.access === 'ADMIN' ? '<button class="btn primary" style="margin-top:1rem">Speichern</button>' : ''}</form>
      <form class="panel" data-mod="events"><h3>Events</h3><div class="form-grid" style="margin-top:1rem">
        ${field('Standard-Kanal', channelSelect('defaultChannelId', ev.config.defaultChannelId, { none: '— Kanal des Befehls —' }))}
        ${field('Ankündigungskanal', channelSelect('announceChannelId', ev.config.announceChannelId), { hint: 'Neue Events werden zusätzlich hier verlinkt' })}
        ${field('Event-Manager-Rolle', roleSelect('managerRoleId', ev.config.managerRoleId), { hint: 'Darf Events erstellen (neben „Events verwalten“)' })}
        ${field('Standard-Erinnerungen (Minuten)', `<input name="defaultReminders" data-list value="${ev.config.defaultReminders.join(', ')}">`)}
        <div class="wide">${toggle('dmReminders', ev.config.dmReminders, 'Teilnehmer zusätzlich per DM erinnern')}</div>
      </div>${canEdit ? '<button class="btn primary" style="margin-top:1rem">Speichern</button>' : ''}</form>
      <form class="panel" data-mod="scoreboards"><h3>Scoreboards</h3><div class="form-grid" style="margin-top:1rem">
        ${field('Prüf-Kanal für Highscores', channelSelect('reviewChannelId', sb.config.reviewChannelId, { none: '— Kanal der Einreichung —' }), { hint: 'Moderatoren bestätigen Einreichungen dort per Button' })}
      </div>${canEdit ? '<button class="btn primary" style="margin-top:1rem">Speichern</button>' : ''}</form>
      <form class="panel" data-mod="roles"><h3>Rollen</h3><div class="form-grid" style="margin-top:1rem">
        <div>${toggle('removeReactionAfterUse', ro.config.removeReactionAfterUse, 'Reaktion nach Vergabe entfernen')}</div>
        <div>${toggle('waitForScreening', ro.config.waitForScreening, 'Autorollen erst nach Regel-Akzeptanz vergeben')}</div>
      </div>${canEdit ? '<button class="btn primary" style="margin-top:1rem">Speichern</button>' : ''}</form>`;
    el.querySelector('[data-guild]').onsubmit = async (e) => { e.preventDefault(); const d = readForm(e.target); await attempt(() => gapi('PATCH', '', d), 'Zeitzone gespeichert'); g.timezone = d.timezone; };
    for (const f of el.querySelectorAll('[data-mod]')) f.onsubmit = async (e) => { e.preventDefault(); await attempt(() => gapi('PATCH', `/modules/${f.dataset.mod}/config`, readForm(f)), 'Gespeichert'); };
  },
};
