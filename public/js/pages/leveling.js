import { state, esc, gapi, attempt, modal, confirmDialog, num, resolveUsers, person } from '../core.js';
import { field, channelSelect, roleSelect, options, readForm, picker, bindPickers, toggle, roleTag, barChart, pager } from '../ui.js';

export default {
  async render(el) {
    const canEdit = state.guild.access !== 'VIEWER';
    let tab = 'ranking';
    let page = 0;
    const draw = async () => {
      const head = `<div class="page-head"><div><h1>Level &amp; XP</h1><p>Mitglieder sammeln XP fürs Schreiben (und optional im Sprachkanal). Ab bestimmten Leveln vergibt der Bot Rollen.</p></div></div>
        <div class="tabs">${[['ranking', 'Rangliste'], ['rewards', 'Belohnungen'], ['config', 'Einstellungen']].map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}</div>`;
      if (tab === 'ranking') {
        const [lb, dist] = await Promise.all([gapi('GET', `/leveling/leaderboard?page=${page}&limit=25`), gapi('GET', '/leveling/distribution')]);
        const user = await resolveUsers(lb.rows.map((r) => r.userId));
        el.innerHTML = `${head}
          <div class="panel flush"><div class="table-wrap"><table><thead><tr><th>Rang</th><th>Mitglied</th><th class="num">Level</th><th>Fortschritt</th><th class="num">XP</th><th class="num">Nachrichten</th>${canEdit ? '<th></th>' : ''}</tr></thead><tbody>
          ${lb.rows.map((r) => `<tr><td class="place ${r.rank <= 3 ? `p${r.rank}` : ''}">${r.rank}</td><td>${person(user(r.userId))}</td><td class="num"><b>${r.level}</b></td>
            <td><div class="bar"><i style="width:${Math.round(r.progress.ratio * 100)}%"></i></div><span class="muted small">${num(r.progress.current)} / ${num(r.progress.needed)}</span></td>
            <td class="num">${num(r.xp)}</td><td class="num">${num(r.messages)}</td>
            ${canEdit ? `<td><div class="actions"><button class="btn" data-xp="${r.userId}">XP ändern</button></div></td>` : ''}</tr>`).join('') || '<tr><td colspan="7"><div class="empty">Noch hat niemand XP gesammelt.</div></td></tr>'}
          </tbody></table></div>${pager(page, lb.total, 25)}</div>
          <div class="panel" style="margin-top:1rem"><h3>Verteilung nach Level</h3><div style="margin-top:1rem;max-width:760px">${barChart(dist.slice(0, 40).map((d) => ({ label: String(d.level), values: [d.count] })), ['#9b8cff'])}</div>
          ${canEdit ? '<button class="btn" data-xp="" style="margin-top:1rem">XP für Mitglied anpassen</button>' : ''}</div>`;
        for (const b of el.querySelectorAll('[data-page]')) b.onclick = () => { page = Number(b.dataset.page); draw(); };
        for (const b of el.querySelectorAll('[data-xp]')) b.onclick = () => modal({
          title: 'XP anpassen',
          body: `<div class="form-grid">${field('Benutzer-ID', `<input name="userId" required pattern="\\d{17,20}" value="${esc(b.dataset.xp)}">`, { hint: 'Rechtsklick auf Mitglied → ID kopieren (Entwicklermodus)' })}
            ${field('Aktion', `<select name="mode">${options([['add', 'Hinzufügen'], ['remove', 'Abziehen'], ['set', 'Setzen']], 'add')}</select>`)}
            ${field('Menge', '<input type="number" name="amount" min="0" required value="100">')}</div>`,
          onSubmit: async (f) => { await attempt(() => gapi('POST', '/leveling/xp', readForm(f)), 'XP angepasst'); draw(); return true; },
        });
      } else if (tab === 'rewards') {
        const rewards = await gapi('GET', '/leveling/rewards');
        el.innerHTML = `${head}<div class="section-head"><p class="muted">Erreicht ein Mitglied das Level, bekommt es die Rolle. „Ersetzen“ entfernt sie wieder, sobald eine höhere Belohnung erreicht ist.</p>${canEdit ? '<button class="btn primary" data-add>Belohnung hinzufügen</button>' : ''}</div>
          <div class="panel flush"><div class="rows">${rewards.map((r) => `<div class="row"><span class="tag signal">Level ${r.level}</span><div class="grow">${roleTag(r.roleId)} ${r.removeOnHigher ? '<span class="tag">wird ersetzt</span>' : ''}</div>${canEdit ? `<button class="btn danger" data-del="${r.id}">Entfernen</button>` : ''}</div>`).join('') || '<div class="empty">Noch keine Belohnungen.</div>'}</div></div>`;
        el.querySelector('[data-add]')?.addEventListener('click', () => modal({
          title: 'Level-Belohnung', body: `<div class="form-grid">${field('Level', '<input type="number" name="level" min="1" max="1000" required value="5">')}${field('Rolle', roleSelect('roleId', null, { none: false, assignable: true }))}<div class="wide">${toggle('removeOnHigher', false, 'Bei höherer Belohnung entfernen')}</div></div>`,
          onSubmit: async (f) => { await attempt(() => gapi('POST', '/leveling/rewards', readForm(f)), 'Belohnung gespeichert'); draw(); return true; },
        }));
        for (const b of el.querySelectorAll('[data-del]')) b.onclick = async () => { if (await confirmDialog('Belohnung entfernen?')) { await attempt(() => gapi('DELETE', `/leveling/rewards/${b.dataset.del}`), 'Entfernt'); draw(); } };
      } else {
        const { config: c } = await gapi('GET', '/modules/leveling/config');
        el.innerHTML = `${head}<form class="panel" data-cfg><div class="form-grid">
          ${field('XP pro Nachricht (min)', `<input type="number" name="xpMin" min="0" max="1000" value="${c.xpMin}">`)}
          ${field('XP pro Nachricht (max)', `<input type="number" name="xpMax" min="0" max="1000" value="${c.xpMax}">`)}
          ${field('Cooldown (Sekunden)', `<input type="number" name="cooldownSeconds" min="0" max="3600" value="${c.cooldownSeconds}">`, { hint: 'Schutz gegen XP-Farming: nur eine XP-Vergabe pro Zeitraum' })}
          ${field('Sprach-XP pro Minute', `<input type="number" name="voiceXpPerMinute" min="0" max="100" value="${c.voiceXpPerMinute}">`, { hint: '0 = aus. Zählt nur mit mind. 2 Personen, nicht stumm' })}
          ${field('Level-Up-Nachricht', `<textarea name="levelUpMessage" maxlength="1500">${esc(c.levelUpMessage)}</textarea>`, { wide: true, hint: 'Platzhalter: {user} {user.name} {level} {rank} {server}' })}
          ${field('Nachricht senden', `<select name="levelUpTarget">${options([['current', 'Im aktuellen Kanal'], ['channel', 'In festem Kanal'], ['dm', 'Per Privatnachricht'], ['none', 'Gar nicht']], c.levelUpTarget)}</select>`)}
          ${field('Fester Kanal', channelSelect('levelUpChannelId', c.levelUpChannelId))}
          ${field('Kartenfarbe', `<input type="color" name="cardAccent" value="${esc(c.cardAccent)}" style="height:42px;padding:4px">`)}
          <div>${toggle('stackRewards', c.stackRewards, 'Belohnungen stapeln')}</div>
          ${field('Keine XP in diesen Kanälen', picker('ignoredChannels', 'channel', c.ignoredChannels), { wide: true })}
          ${field('Keine XP für diese Rollen', picker('ignoredRoles', 'role', c.ignoredRoles), { wide: true })}
          <div class="wide"><h3>XP-Boosts für Rollen</h3><p class="hint">Der höchste Multiplikator zählt.</p>
            <div class="repeat" data-boosts>${c.roleBoosts.map((b) => boostRow(b)).join('')}</div><button type="button" class="btn" data-add-boost style="margin-top:.6rem">Boost hinzufügen</button></div>
        </div>${canEdit ? '<div style="margin-top:1.2rem"><button class="btn primary">Einstellungen speichern</button></div>' : ''}</form>`;
        const f = el.querySelector('[data-cfg]');
        bindPickers(f);
        f.querySelector('[data-add-boost]').onclick = () => f.querySelector('[data-boosts]').insertAdjacentHTML('beforeend', boostRow({ roleId: '', multiplier: 2 }));
        f.addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('.repeat-item').remove(); });
        f.onsubmit = async (e) => {
          e.preventDefault();
          const d = readForm(f);
          const boosts = [...f.querySelectorAll('[data-boosts] .repeat-item')].map((row) => ({ roleId: row.querySelector('[data-r]').value, multiplier: Number(row.querySelector('[data-m]').value) })).filter((x) => x.roleId);
          const body = { ...d, roleBoosts: boosts };
          await attempt(() => gapi('PATCH', '/modules/leveling/config', body), 'Einstellungen gespeichert');
        };
      }
      for (const b of el.querySelectorAll('[data-tab]')) b.onclick = () => { tab = b.dataset.tab; draw(); };
    };
    await draw();
  },
};

function boostRow(b) {
  return `<div class="repeat-item">${field('Rolle', roleSelect('', b.roleId, { none: '— Rolle —' }).replace('<select name=""', '<select data-r'))}${field('Multiplikator', `<input type="number" data-m step="0.1" min="0" max="10" value="${b.multiplier}">`)}<button type="button" class="btn danger" data-rm>Entfernen</button></div>`;
}
