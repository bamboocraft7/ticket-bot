import { state, esc, gapi, attempt, modal, confirmDialog, num, fmtDate, resolveUsers, person, toast } from '../core.js';
import { field, channelSelect, roleSelect, options, readForm, toggle, roleTag } from '../ui.js';

const TYPE = { POINTS: 'Punkte', ELO: 'ELO-Ranking', HIGHSCORE: 'Highscore' };

function boardForm(b) {
  return `<div class="form-grid">
    ${field('Name', `<input name="name" required maxlength="60" value="${esc(b?.name ?? '')}">`)}
    ${b ? '' : field('Art', `<select name="type">${options(Object.entries(TYPE), 'ELO')}</select>`)}
    ${field('Spiel', `<input name="game" maxlength="60" placeholder="z. B. Minecraft PvP" value="${esc(b?.game ?? '')}">`)}
    ${field('Beschreibung', `<textarea name="description" maxlength="500">${esc(b?.description ?? '')}</textarea>`, { wide: true })}
    ${field('Start-Rating (ELO)', `<input type="number" name="startingRating" min="0" max="5000" value="${b?.startingRating ?? 1000}">`)}
    ${field('K-Faktor (ELO)', `<input type="number" name="kFactor" min="1" max="200" value="${b?.kFactor ?? 32}">`, { hint: 'Höher = größere Sprünge pro Match' })}
    ${field('Öffentliches Leaderboard in', channelSelect('publicChannelId', b?.publicChannelId, { none: '— nicht posten —' }), { hint: 'Wird automatisch aktualisiert' })}
    ${field('Plätze im Leaderboard', `<input type="number" name="publicSize" min="3" max="25" value="${b?.publicSize ?? 10}">`)}
    ${field('Moderator-Rolle', roleSelect('moderatorRoleId', b?.moderatorRoleId, { none: '— nur Admins —' }), { hint: 'Darf Ergebnisse bestätigen und Punkte vergeben' })}
    <div class="wide" style="display:grid;gap:.6rem">${toggle('requireConfirmation', b?.requireConfirmation ?? true, 'Gemeldete Ergebnisse müssen bestätigt werden')}
    ${toggle('opponentCanConfirm', b?.opponentCanConfirm ?? false, 'Gegner darf das Ergebnis bestätigen')}
    ${toggle('lowerIsBetter', b?.lowerIsBetter ?? false, 'Highscore: niedriger ist besser (z. B. Zeiten)')}</div>
  </div>`;
}

const valueCell = (b, e) => (b.type === 'ELO' ? `<b>${e.rating}</b> <span class="muted small">Peak ${e.peakRating}</span>` : b.type === 'HIGHSCORE' ? `<b>${num(e.highscore)}</b>` : `<b>${num(e.points)}</b>`);

export default {
  async render(el, { rest }) {
    const canEdit = state.guild.access !== 'VIEWER';
    let selected = rest?.[0] ?? null;
    let tab = 'standings';
    let seasonId = '';
    const draw = async () => {
      const boards = await gapi('GET', '/scoreboards');
      if (!selected && boards.length) selected = boards[0].id;
      const b = boards.find((x) => x.id === selected);
      let detail = '';
      if (b) {
        const tabs = [['standings', 'Rangliste'], ['review', 'Bestätigungen'], ['matches', 'Matches'], ['seasons', 'Saisons'], ['rewards', 'Belohnungen']];
        let body = '';
        if (tab === 'standings') {
          const rows = await gapi('GET', `/scoreboards/${b.id}/standings?limit=100${seasonId ? `&season=${seasonId}` : ''}`);
          const user = await resolveUsers(rows.map((r) => r.userId));
          body = `<div class="row" style="padding:0 0 1rem;gap:.6rem"><select data-season style="max-width:260px">${b.seasons.map((s) => `<option value="${s.id}" ${(seasonId || b.seasons.find((x) => x.active)?.id) === s.id ? 'selected' : ''}>${esc(s.name)}${s.active ? ' (aktiv)' : ''}</option>`).join('')}</select>
            ${canEdit ? `<button class="btn" data-points>${b.type === 'HIGHSCORE' ? 'Highscore eintragen' : 'Punkte vergeben'}</button>${b.type !== 'HIGHSCORE' ? '<button class="btn" data-match>Match eintragen</button>' : ''}` : ''}
            <a class="btn ghost" href="#/public/${state.guild.id}/board/${b.id}" target="_blank" rel="noopener">Öffentliche Ansicht</a></div>
            <div class="panel flush"><div class="table-wrap"><table><thead><tr><th>Platz</th><th>Spieler</th><th class="num">${TYPE[b.type]}</th><th class="num">S / N / U</th><th class="num">Serie</th></tr></thead><tbody>
            ${rows.map((e) => `<tr><td class="place ${e.place <= 3 ? `p${e.place}` : ''}">${e.place}</td><td>${person(user(e.userId))}</td><td class="num">${valueCell(b, e)}</td><td class="num">${e.wins} / ${e.losses} / ${e.draws}</td><td class="num">${e.streak > 0 ? `🔥 ${e.streak}` : e.streak < 0 ? `${e.streak}` : '–'}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">Noch keine Einträge in dieser Saison.</div></td></tr>'}
            </tbody></table></div></div>`;
        } else if (tab === 'review') {
          const [matches, subs] = await Promise.all([gapi('GET', `/scoreboards/${b.id}/matches?status=PENDING`), gapi('GET', `/scoreboards/${b.id}/submissions`)]);
          const user = await resolveUsers([...matches.flatMap((m) => m.participants.map((p) => p.userId)), ...subs.map((s) => s.userId)]);
          const teamText = (m, t) => m.participants.filter((p) => p.team === t).map((p) => esc(user(p.userId).name)).join(', ');
          body = `<div class="panel flush"><div class="rows">
            ${matches.map((m) => `<div class="row"><span class="tag warn">Match</span><div class="grow"><b>${m.winningTeam === null ? '🤝 ' : '🏆 '}${teamText(m, 0)}</b> <span class="muted">${m.winningTeam === null ? 'unentschieden gegen' : 'besiegt'}</span> ${teamText(m, 1)}${m.scoreText ? ` <span class="tag">${esc(m.scoreText)}</span>` : ''}<div class="muted small">gemeldet ${fmtDate(m.createdAt)}</div></div>
              ${canEdit ? `<div class="actions"><button class="btn primary" data-mdec="${m.id}:confirm">Bestätigen</button><button class="btn danger" data-mdec="${m.id}:reject">Ablehnen</button></div>` : ''}</div>`).join('')}
            ${subs.map((s) => `<div class="row"><span class="tag info">Highscore</span><div class="grow">${person(user(s.userId))} meldet <b>${num(s.value)}</b>${s.proofUrl ? ` · <a href="${esc(s.proofUrl)}" target="_blank" rel="noopener">Beweis ansehen</a>` : ''}</div>
              ${canEdit ? `<div class="actions"><button class="btn primary" data-sdec="${s.id}:confirm">Bestätigen</button><button class="btn danger" data-sdec="${s.id}:reject">Ablehnen</button></div>` : ''}</div>`).join('')}
            ${!matches.length && !subs.length ? '<div class="empty">Nichts zu bestätigen.</div>' : ''}</div></div>`;
        } else if (tab === 'matches') {
          const matches = await gapi('GET', `/scoreboards/${b.id}/matches?status=CONFIRMED`);
          const user = await resolveUsers(matches.flatMap((m) => m.participants.map((p) => p.userId)));
          body = `<div class="panel flush"><div class="rows">${matches.map((m) => {
            const side = (t) => m.participants.filter((p) => p.team === t).map((p) => `${esc(user(p.userId).name)}${p.ratingDelta != null && b.type === 'ELO' ? ` <span style="color:${p.ratingDelta >= 0 ? 'var(--ok)' : 'var(--bad)'}">${p.ratingDelta >= 0 ? '+' : ''}${p.ratingDelta}</span>` : ''}`).join(', ');
            return `<div class="row"><div class="grow"><b>${side(0)}</b> <span class="muted">${m.winningTeam === null ? 'unentschieden gegen' : m.winningTeam === 0 ? 'besiegt' : 'verliert gegen'}</span> ${side(1)}</div>${m.scoreText ? `<span class="tag">${esc(m.scoreText)}</span>` : ''}<span class="muted small">${fmtDate(m.createdAt)}</span></div>`;
          }).join('') || '<div class="empty">Noch keine bestätigten Matches.</div>'}</div></div>`;
        } else if (tab === 'seasons') {
          body = `${canEdit ? '<div class="section-head"><p class="muted">Beim Saisonende wird die Tabelle archiviert, Platzierungsrollen verteilt und alle starten neu.</p><button class="btn primary" data-endseason>Saison beenden</button></div>' : ''}
            <div class="panel flush"><div class="rows">${b.seasons.map((s) => `<div class="row"><div class="grow"><b>${esc(s.name)}</b> ${s.active ? '<span class="tag ok">aktiv</span>' : ''}<div class="muted small">${fmtDate(s.startedAt, { dateStyle: 'medium' })}${s.endedAt ? ` – ${fmtDate(s.endedAt, { dateStyle: 'medium' })}` : ''}</div></div><button class="btn" data-viewseason="${s.id}">Tabelle ansehen</button></div>`).join('')}</div></div>`;
        } else if (tab === 'rewards') {
          body = `<div class="split"><div class="panel flush"><div class="rows">${b.rewards.map((r) => `<div class="row"><span class="tag signal">Platz ${r.fromPlace}${r.toPlace !== r.fromPlace ? `–${r.toPlace}` : ''}</span><div class="grow">${roleTag(r.roleId)}</div>${canEdit ? `<button class="btn danger" data-delreward="${r.id}">Entfernen</button>` : ''}</div>`).join('') || '<div class="empty">Keine Belohnungen.</div>'}</div></div>
            ${canEdit ? `<form class="panel" data-addreward><h3>Rolle für Platzierung</h3><p class="hint">Wird alle 15 Minuten und bei Saisonende abgeglichen.</p><div class="form-grid" style="margin-top:1rem">${field('Von Platz', '<input type="number" name="fromPlace" min="1" max="100" value="1">')}${field('Bis Platz', '<input type="number" name="toPlace" min="1" max="100" value="1">')}${field('Rolle', roleSelect('roleId', null, { none: false, assignable: true }), { wide: true })}</div><button class="btn primary" style="margin-top:1rem">Hinzufügen</button></form>` : ''}</div>`;
        }
        detail = `<div class="panel" style="margin-bottom:1rem"><div class="row" style="padding:0;border:0"><div class="grow"><h2>${esc(b.name)}</h2><p class="muted">${TYPE[b.type]}${b.game ? ` · ${esc(b.game)}` : ''} · ${b._count.matches} Matches${b.requireConfirmation ? ' · Bestätigung nötig' : ''}</p></div>
          ${canEdit ? '<div class="actions"><button class="btn" data-editboard>Einstellungen</button><button class="btn danger" data-delboard>Löschen</button></div>' : ''}</div></div>
          <div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}</div>${body}`;
      }
      el.innerHTML = `<div class="page-head"><div><h1>Scoreboards</h1><p>Ranglisten für eure Spiele: Punkte, ELO aus Matches oder Highscores – mit Saisons, Turnieren und Belohnungen. Ideal für Minecraft-PvP und Community-Wettbewerbe.</p></div>
        ${canEdit ? '<button class="btn primary" data-new>Scoreboard erstellen</button>' : ''}</div>
        ${boards.length ? `<div class="tabs">${boards.map((x) => `<button data-board="${x.id}" class="${x.id === selected ? 'active' : ''}">${esc(x.name)}</button>`).join('')}</div>${detail}` : '<div class="panel empty"><p>Noch keine Scoreboards. Lege eines für dein Spiel an, z. B. „Minecraft PvP“ mit ELO-Ranking.</p></div>'}`;

      el.querySelector('[data-new]')?.addEventListener('click', () => modal({ title: 'Scoreboard erstellen', body: boardForm(null), wide: true,
        onSubmit: async (f) => { const nb = await attempt(() => gapi('POST', '/scoreboards', readForm(f)), 'Scoreboard erstellt'); selected = nb.id; tab = 'standings'; draw(); return true; } }));
      for (const x of el.querySelectorAll('[data-board]')) x.onclick = () => { selected = x.dataset.board; tab = 'standings'; seasonId = ''; draw(); };
      for (const x of el.querySelectorAll('[data-tab]')) x.onclick = () => { tab = x.dataset.tab; draw(); };
      if (!b) return;
      el.querySelector('[data-season]')?.addEventListener('change', (e) => { seasonId = e.target.value; draw(); });
      el.querySelector('[data-editboard]')?.addEventListener('click', () => modal({ title: 'Scoreboard-Einstellungen', body: boardForm(b), wide: true,
        onSubmit: async (f) => { await attempt(() => gapi('PATCH', `/scoreboards/${b.id}`, readForm(f)), 'Gespeichert'); draw(); return true; } }));
      el.querySelector('[data-delboard]')?.addEventListener('click', async () => { if (await confirmDialog(`„${b.name}“ mit allen Saisons und Matches löschen?`)) { await attempt(() => gapi('DELETE', `/scoreboards/${b.id}`), 'Gelöscht'); selected = null; draw(); } });
      el.querySelector('[data-points]')?.addEventListener('click', () => modal({
        title: b.type === 'HIGHSCORE' ? 'Highscore eintragen' : 'Punkte vergeben',
        body: `<div class="form-grid">${field('Benutzer-ID', '<input name="userId" required pattern="\\d{17,20}">')}${b.type === 'HIGHSCORE' ? field('Wert', '<input type="number" step="any" name="value" required>') : `${field('Aktion', `<select name="mode">${options([['add', 'Hinzufügen'], ['remove', 'Abziehen'], ['set', 'Setzen']], 'add')}</select>`)}${field('Punkte', '<input type="number" name="amount" required value="10">')}${field('Grund', '<input name="reason" maxlength="200">', { wide: true })}`}</div>`,
        onSubmit: async (f) => { await attempt(() => gapi('POST', `/scoreboards/${b.id}/${b.type === 'HIGHSCORE' ? 'highscore' : 'points'}`, readForm(f)), 'Eingetragen'); draw(); return true; },
      }));
      el.querySelector('[data-match]')?.addEventListener('click', () => modal({
        title: 'Match eintragen',
        body: `<div class="form-grid">${field('Team A / Sieger (IDs, kommagetrennt)', '<input name="a" required>')}${field('Team B (IDs, kommagetrennt)', '<input name="b" required>')}
          ${field('Ergebnis', `<select name="result">${options([['0', 'Team A gewinnt'], ['1', 'Team B gewinnt'], ['draw', 'Unentschieden']], '0')}</select>`)}${field('Spielstand', '<input name="scoreText" maxlength="100" placeholder="z. B. 3:1">')}</div>`,
        onSubmit: async (f) => {
          const d = readForm(f);
          const ids = (s) => s.split(/[,\s]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean);
          await attempt(() => gapi('POST', `/scoreboards/${b.id}/matches`, { teams: [ids(d.a), ids(d.b)], winningTeam: d.result === 'draw' ? null : Number(d.result), scoreText: d.scoreText || null, confirm: true }), 'Match verbucht');
          draw();
          return true;
        },
      }));
      for (const x of el.querySelectorAll('[data-mdec]')) x.onclick = async () => { const [id, d] = x.dataset.mdec.split(':'); await attempt(() => gapi('POST', `/scoreboards/${b.id}/matches/${id}/${d}`, {}), d === 'confirm' ? 'Bestätigt' : 'Abgelehnt'); draw(); };
      for (const x of el.querySelectorAll('[data-sdec]')) x.onclick = async () => { const [id, d] = x.dataset.sdec.split(':'); await attempt(() => gapi('POST', `/scoreboards/${b.id}/submissions/${id}/${d}`, {}), d === 'confirm' ? 'Bestätigt' : 'Abgelehnt'); draw(); };
      el.querySelector('[data-endseason]')?.addEventListener('click', () => modal({ title: 'Saison beenden', body: field('Name der neuen Saison', `<input name="name" maxlength="60" placeholder="Saison ${(b.seasons[0]?.number ?? 0) + 1}">`), submit: 'Saison beenden', danger: true,
        onSubmit: async (f) => { const r = await attempt(() => gapi('POST', `/scoreboards/${b.id}/seasons/end`, { name: readForm(f).name || undefined })); toast(`${r.ended.name} archiviert – ${r.next.name} läuft`, 'ok'); seasonId = ''; draw(); return true; } }));
      for (const x of el.querySelectorAll('[data-viewseason]')) x.onclick = () => { seasonId = x.dataset.viewseason; tab = 'standings'; draw(); };
      el.querySelector('[data-addreward]')?.addEventListener('submit', async (e) => { e.preventDefault(); await attempt(() => gapi('POST', `/scoreboards/${b.id}/rewards`, readForm(e.target)), 'Belohnung gespeichert'); draw(); });
      for (const x of el.querySelectorAll('[data-delreward]')) x.onclick = async () => { await attempt(() => gapi('DELETE', `/scoreboards/${b.id}/rewards/${x.dataset.delreward}`), 'Entfernt'); draw(); };
    };
    let t;
    state.liveHandlers.add((m) => { if (m.type.startsWith('scoreboards:')) { clearTimeout(t); t = setTimeout(draw, 800); } });
    await draw();
  },
};
