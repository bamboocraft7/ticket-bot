import { state, esc, gapi, attempt, modal, confirmDialog } from '../core.js';
import { field, channelSelect, roleSelect, options, readForm, toggle, roleTag, channelName } from '../ui.js';

const TYPE = { REACTION: 'Emoji-Reaktionen', BUTTON: 'Buttons', SELECT: 'Auswahlmenü' };
const STYLE = [[1, 'Blau'], [2, 'Grau'], [3, 'Grün'], [4, 'Rot']];
const COND = { MEMBER_DAYS: 'Tage auf dem Server ≥', MESSAGE_COUNT: 'Nachrichten ≥', LEVEL: 'Level ≥', HAS_ROLE: 'Hat Rolle' };

function optionRow(o = {}) {
  return `<div class="repeat-item">
    ${field('Rolle', roleSelect('', o.roleId, { none: '— Rolle —', assignable: true }).replace('<select name=""', '<select data-role'))}
    ${field('Beschriftung', `<input data-label maxlength="80" value="${esc(o.label ?? '')}">`)}
    ${field('Emoji', `<input data-emoji maxlength="64" placeholder="🎮 oder <:name:id>" value="${esc(o.emoji ?? '')}">`)}
    ${field('Beschreibung', `<input data-desc maxlength="100" value="${esc(o.description ?? '')}">`)}
    ${field('Button-Farbe', `<select data-style>${options(STYLE, o.style ?? 2)}</select>`)}
    <button type="button" class="btn danger" data-rm>Entfernen</button></div>`;
}

function menuForm(m) {
  return `<div class="form-grid">
    ${field('Art', `<select name="type">${options(Object.entries(TYPE), m?.type ?? 'BUTTON')}</select>`)}
    ${field('Kanal', channelSelect('channelId', m?.channelId, { none: false }))}
    ${field('Titel', `<input name="title" required maxlength="200" value="${esc(m?.title ?? 'Wähle deine Rollen')}">`, { wide: true })}
    ${field('Text', `<textarea name="description" maxlength="2000">${esc(m?.description ?? '')}</textarea>`, { wide: true })}
    ${field('Farbe', `<input type="color" data-color value="#${(m?.color ?? 0x5865f2).toString(16).padStart(6, '0')}" style="height:42px;padding:4px">`)}
    ${field('Voraussetzung', roleSelect('requiredRoleId', m?.requiredRoleId, { none: '— alle Mitglieder —' }))}
    ${field('Mindestauswahl (Auswahlmenü)', `<input type="number" name="minValues" min="0" max="25" value="${m?.minValues ?? 0}">`)}
    ${field('Höchstauswahl (Auswahlmenü)', `<input type="number" name="maxValues" min="1" max="25" value="${m?.maxValues ?? ''}" placeholder="alle">`)}
    <div class="wide">${toggle('exclusive', m?.exclusive ?? false, 'Exklusiv: nur eine Rolle dieser Gruppe gleichzeitig')}</div>
    <div class="wide"><h3>Rollen</h3><div class="repeat" data-opts style="margin-top:.6rem">${(m?.options?.length ? m.options : [{}]).map(optionRow).join('')}</div>
      <button type="button" class="btn" data-add-opt style="margin-top:.6rem">Rolle hinzufügen</button></div>
  </div>`;
}

export default {
  async render(el) {
    const canEdit = state.guild.access !== 'VIEWER';
    let tab = 'menus';
    const draw = async () => {
      const head = `<div class="page-head"><div><h1>Rollen</h1><p>Mitglieder wählen ihre Rollen selbst – per Reaktion, Button oder Auswahlmenü. Dazu kommen Rollen beim Beitritt und Rollen nach Bedingungen.</p></div></div>
        <div class="tabs">${[['menus', 'Rollenmenüs'], ['auto', 'Beim Beitritt'], ['cond', 'Nach Bedingungen']].map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}</div>`;
      if (tab === 'menus') {
        const menus = await gapi('GET', '/roles/menus');
        el.innerHTML = `${head}<div class="section-head"><span></span>${canEdit ? '<button class="btn primary" data-new>Menü erstellen</button>' : ''}</div>
          <div class="panel flush"><div class="rows">${menus.map((m) => `<div class="row"><div class="grow"><div class="title">${esc(m.title)} <span class="tag">${TYPE[m.type]}</span>${m.exclusive ? ' <span class="tag signal">exklusiv</span>' : ''}${m.messageId ? ' <span class="tag ok">veröffentlicht</span>' : ' <span class="tag warn">nicht gepostet</span>'}</div>
            <div class="muted small">${esc(channelName(m.channelId))}</div><div class="chips">${m.options.map((o) => `${o.emoji ? esc(o.emoji) + ' ' : ''}${roleTag(o.roleId)}`).join(' ')}</div></div>
            ${canEdit ? `<div class="actions"><button class="btn primary" data-pub="${m.id}">${m.messageId ? 'Aktualisieren' : 'Veröffentlichen'}</button><button class="btn" data-edit="${m.id}">Bearbeiten</button><button class="btn danger" data-del="${m.id}">Löschen</button></div>` : ''}</div>`).join('') || '<div class="empty"><p>Noch keine Rollenmenüs.</p></div>'}</div></div>`;
        const open = (m) => modal({
          title: m ? 'Menü bearbeiten' : 'Rollenmenü erstellen', body: menuForm(m), wide: true,
          bind: (f) => {
            f.querySelector('[data-add-opt]').onclick = () => f.querySelector('[data-opts]').insertAdjacentHTML('beforeend', optionRow());
            f.addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('.repeat-item').remove(); });
          },
          onSubmit: async (f) => {
            const d = readForm(f);
            d.color = parseInt(f.querySelector('[data-color]').value.slice(1), 16);
            d.options = [...f.querySelectorAll('[data-opts] .repeat-item')].map((r) => ({
              roleId: r.querySelector('[data-role]').value, label: r.querySelector('[data-label]').value || state.guild.roles.find((x) => x.id === r.querySelector('[data-role]').value)?.name || 'Rolle',
              emoji: r.querySelector('[data-emoji]').value || null, description: r.querySelector('[data-desc]').value || null, style: Number(r.querySelector('[data-style]').value),
            })).filter((o) => o.roleId);
            await attempt(() => (m ? gapi('PUT', `/roles/menus/${m.id}`, d) : gapi('POST', '/roles/menus', d)), 'Menü gespeichert');
            draw();
            return true;
          },
        });
        el.querySelector('[data-new]')?.addEventListener('click', () => open(null));
        for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => open(menus.find((m) => m.id === b.dataset.edit));
        for (const b of el.querySelectorAll('[data-pub]')) b.onclick = async () => { await attempt(() => gapi('POST', `/roles/menus/${b.dataset.pub}/publish`, {}), 'Menü in Discord veröffentlicht'); draw(); };
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Menü und Discord-Nachricht löschen?')) { await attempt(() => gapi('DELETE', `/roles/menus/${b.dataset.del}`), 'Gelöscht'); draw(); } };
      } else if (tab === 'auto') {
        const list = await gapi('GET', '/roles/autoroles');
        const TARGET = { ALL: 'Alle', HUMANS: 'Nur Menschen', BOTS: 'Nur Bots' };
        el.innerHTML = `${head}<div class="split"><div class="panel flush"><div class="rows">${list.map((a) => `<div class="row"><div class="grow">${roleTag(a.roleId)} <span class="tag">${TARGET[a.target]}</span>${a.delaySeconds ? ` <span class="tag">nach ${a.delaySeconds}s</span>` : ''}</div>${canEdit ? `<button class="btn danger" data-del="${a.id}">Entfernen</button>` : ''}</div>`).join('') || '<div class="empty">Keine Rollen beim Beitritt.</div>'}</div></div>
          ${canEdit ? `<form class="panel" data-add><h3>Rolle beim Beitritt</h3><div class="form-grid" style="margin-top:1rem">${field('Rolle', roleSelect('roleId', null, { none: false, assignable: true }))}${field('Für', `<select name="target">${options(Object.entries(TARGET), 'ALL')}</select>`)}${field('Verzögerung (Sekunden)', '<input type="number" name="delaySeconds" min="0" max="604800" value="0">')}</div><button class="btn primary" style="margin-top:1rem">Hinzufügen</button></form>` : ''}</div>`;
        el.querySelector('[data-add]')?.addEventListener('submit', async (e) => { e.preventDefault(); await attempt(() => gapi('POST', '/roles/autoroles', readForm(e.target)), 'Gespeichert'); draw(); });
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { await attempt(() => gapi('DELETE', `/roles/autoroles/${b.dataset.del}`), 'Entfernt'); draw(); };
      } else {
        const list = await gapi('GET', '/roles/conditional');
        el.innerHTML = `${head}<div class="split"><div class="panel flush"><div class="rows">${list.map((c) => `<div class="row"><div class="grow">${roleTag(c.roleId)} <span class="muted">wenn</span> ${COND[c.condition]} ${c.condition === 'HAS_ROLE' ? roleTag(c.value) : `<b>${esc(c.value)}</b>`}${c.removeIfUnmet ? ' <span class="tag">wird entzogen</span>' : ''}</div>${canEdit ? `<button class="btn danger" data-del="${c.id}">Entfernen</button>` : ''}</div>`).join('') || '<div class="empty">Keine bedingten Rollen.</div>'}</div></div>
          ${canEdit ? `<form class="panel" data-add><h3>Bedingte Rolle</h3><p class="hint">Wird alle 10 Minuten geprüft.</p><div class="form-grid" style="margin-top:1rem">${field('Rolle vergeben', roleSelect('roleId', null, { none: false, assignable: true }))}${field('Bedingung', `<select name="condition">${options(Object.entries(COND), 'MEMBER_DAYS')}</select>`)}${field('Wert', '<input name="value" required placeholder="Zahl oder Rollen-ID">', { hint: 'Bei „Hat Rolle“: Rollen-ID' })}<div>${toggle('removeIfUnmet', false, 'Entziehen, wenn nicht mehr erfüllt')}</div></div><button class="btn primary" style="margin-top:1rem">Hinzufügen</button></form>` : ''}</div>`;
        el.querySelector('[data-add]')?.addEventListener('submit', async (e) => { e.preventDefault(); await attempt(() => gapi('POST', '/roles/conditional', readForm(e.target)), 'Gespeichert'); draw(); });
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { await attempt(() => gapi('DELETE', `/roles/conditional/${b.dataset.del}`), 'Entfernt'); draw(); };
      }
      for (const b of el.querySelectorAll('[data-tab]')) b.onclick = () => { tab = b.dataset.tab; draw(); };
    };
    await draw();
  },
};
