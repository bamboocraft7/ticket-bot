import { esc, get, num } from '../core.js';

/** Öffentliche Rangliste ohne Login: #/public/<guildId> oder #/public/<guildId>/board/<boardId> */
export default {
  async render(root, { guildId, boardId }) {
    const info = await get(`/public/${guildId}`);
    const tabs = [...(info.leveling ? [{ id: '', name: 'Level' }] : []), ...info.boards.map((b) => ({ id: b.id, name: b.name }))];
    const active = boardId ?? (info.leveling ? '' : info.boards[0]?.id ?? '');
    let table = '';
    if (active) {
      const data = await get(`/public/${guildId}/boards/${active}`);
      const val = (r) => (data.board.type === 'ELO' ? num(r.rating) : data.board.type === 'HIGHSCORE' ? num(r.highscore) : num(r.points));
      table = `<table><thead><tr><th>Platz</th><th>Spieler</th><th class="num">${data.board.type === 'ELO' ? 'ELO' : data.board.type === 'HIGHSCORE' ? 'Bestwert' : 'Punkte'}</th><th class="num">S / N / U</th></tr></thead><tbody>
        ${data.rows.map((r) => `<tr><td class="place ${r.place <= 3 ? `p${r.place}` : ''}">${r.place}</td><td><span class="person">${r.avatar ? `<img src="${esc(r.avatar)}" alt="">` : ''}<span>${esc(r.name)}</span></span></td><td class="num"><b>${val(r)}</b></td><td class="num">${r.wins} / ${r.losses} / ${r.draws}</td></tr>`).join('') || '<tr><td colspan="4"><div class="empty">Noch keine Einträge.</div></td></tr>'}</tbody></table>`;
    } else if (info.leveling) {
      const rows = await get(`/public/${guildId}/levels`);
      table = `<table><thead><tr><th>Rang</th><th>Mitglied</th><th class="num">Level</th><th>Fortschritt</th><th class="num">XP</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td class="place ${r.rank <= 3 ? `p${r.rank}` : ''}">${r.rank}</td><td><span class="person">${r.avatar ? `<img src="${esc(r.avatar)}" alt="">` : ''}<span>${esc(r.name)}</span></span></td><td class="num"><b>${r.level}</b></td><td><div class="bar"><i style="width:${Math.round(r.progress * 100)}%"></i></div></td><td class="num">${num(r.xp)}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">Noch keine Einträge.</div></td></tr>'}</tbody></table>`;
    }
    root.innerHTML = `<div style="max-width:960px;margin:0 auto;padding:2rem 1rem">
      <div class="page-head"><div style="display:flex;gap:1rem;align-items:center"><span class="guild-icon" style="width:56px;height:56px;border-radius:16px">${info.icon ? `<img src="${esc(info.icon)}" alt="">` : ''}</span><div><h1>${esc(info.name)}</h1><p>Öffentliche Ranglisten</p></div></div></div>
      <div class="tabs">${tabs.map((t) => `<a href="#/public/${guildId}${t.id ? `/board/${t.id}` : ''}" class="btn ghost ${t.id === active ? 'active' : ''}" style="${t.id === active ? 'color:var(--text);border-bottom:2px solid var(--signal);border-radius:0' : ''}">${esc(t.name)}</a>`).join('')}</div>
      <div class="panel flush"><div class="table-wrap">${table || '<div class="empty">Keine öffentlichen Ranglisten.</div>'}</div></div>
      <p class="muted small" style="margin-top:1rem">Bereitgestellt von Voxel Bot</p></div>`;
  },
};
