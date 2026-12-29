// "My progress": saved players, their reviewed games, a report, and the account.
import { el } from './board.js';
import { buildProfile, quickAdvice } from './profile.js';
import { rich } from './coach.js';
import * as history from './history.js';
import * as server from './server.js';

const $ = id => document.getElementById(id);
const PHASES = { opening: 'Opening', middlegame: 'Middlegame', endgame: 'Endgame' };
const KINDS = { 'missed-tactic': 'Missed tactic', 'allowed-tactic': 'Allowed a tactic', 'missed-mate': 'Missed mate', positional: 'Positional' };
const pct = v => (v ? v.toFixed(0) + '%' : 'n/a');
const day = t => new Date(t).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });
const table = (head, rows) => el('table', {}, head ? el('thead', {}, el('tr', {}, ...head.map(h => el('th', { scope: 'col' }, h)))) : '', el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map((c, i) => el(i ? 'td' : 'th', i ? {} : { scope: 'row' }, c))))));
const section = (title, ...kids) => el('section', {}, el('div', { className: 'head' }, el('h2', {}, title)), ...kids);

let chosen = null, app;
const say = (id, text = '') => { $(id).textContent = text; };

async function drawPlayers() {
  let list;
  try { list = await history.players(); } catch (e) { $('player-list').replaceChildren(el('li', { className: 'bad' }, e.message)); return; }
  if (!list.some(p => p.id === chosen)) chosen = (list.find(p => p.games) ?? list[0])?.id ?? null;
  $('player-list').replaceChildren(...list.map(p => {
    const pick = el('button', { className: 'name', 'aria-pressed': String(p.id === chosen), onclick: () => { chosen = p.id; open(); } }, el('b', {}, p.username), el('span', {}, `${history.SOURCES[p.source]}, ${p.games} reviewed`));
    const remove = el('button', { 'aria-label': `Remove ${p.username}` }, 'Remove');
    remove.onclick = async () => { // the second click removes
      if (!remove.dataset.sure) { remove.dataset.sure = 1; remove.textContent = p.games ? `Delete ${p.games} reviews?` : 'Really remove?'; return; }
      try { await history.removePlayer(p.id); open(); } catch (e) { say('player-status', e.message); }
    };
    return el('li', {}, pick, p.source === 'pgn' ? '' : el('button', { onclick: () => app.findGames(p.source, p.username) }, 'Get games'), remove);
  }));
  if (!list.length) $('player-list').append(el('li', { className: 'wait' }, 'No players yet. Add your username, or review one of your games.'));
}

let run = 0;
async function drawReport() {
  const id = chosen, mine = ++run, host = $('report');
  if (!id) { host.replaceChildren(); return; }
  let data;
  try { data = await history.reviews(id); } catch (e) { if (mine === run) host.replaceChildren(el('p', { className: 'bad' }, e.message)); return; }
  if (mine !== run) return;
  const games = data.reviews;
  if (!games.length) { host.replaceChildren(el('p', { className: 'wait' }, 'No reviewed games for this player yet. Each game you review to the end is added here.')); return; }
  const p = buildProfile(games), t = p.tactics;
  const tile = (name, value) => el('div', {}, el('span', {}, name), el('b', {}, value));
  host.replaceChildren(
    el('div', { className: 'tiles' }, tile('Games reviewed', String(p.games)), tile('Won, drawn, lost', `${p.record.wins} / ${p.record.draws} / ${p.record.losses}`), tile('Average accuracy', pct(p.accuracy)), tile('Blunders per 100 moves', String(p.per100.blunders)), p.elo ? tile('Average rating', String(p.elo)) : ''),
    section('How to improve', el('ul', { className: 'tips' }, ...quickAdvice(p).map(x => el('li', {}, x)))),
    el('div', { className: 'two' },
      section('Accuracy by situation', table(null, [...Object.keys(PHASES).map(k => [PHASES[k], pct(p.phases[k].acc)]), ['Quiet positions', pct(p.quietAcc)], ['Sharp positions', pct(p.sharpAcc)], ['As White', pct(p.byColor.w.acc)], ['As Black', pct(p.byColor.b.acc)]])),
      section('Tactics and results', table(null, [['Missed a winning tactic', String(t.missedTactics)], ['Walked into a tactic', String(t.allowedTactics)], ['Missed a forced mate', String(t.missedMates)], ['Won from a winning position', p.conversion.winningGames ? `${p.conversion.converted} of ${p.conversion.winningGames}` : 'n/a'], ['Saved a losing position', p.defense.losingGames ? `${p.defense.saved} of ${p.defense.losingGames}` : 'n/a']]))),
    coachReport(id, data.report, p.games),
    section('Biggest mistakes', el('ul', { className: 'rows' }, ...p.worstMistakes.map(m => el('li', {}, el('button', { onclick: () => app.openFen(m.fen) }, el('b', {}, `${m.moveNo} ${m.san}`), el('span', {}, `${KINDS[m.kind]}${m.best ? `, best was ${m.best}` : ''}`), el('span', {}, `−${m.loss}`)))))),
    section('Openings', table(['Opening', 'Side', 'Games', 'Won / drawn / lost', 'Accuracy'], p.openings.slice(0, 12).map(o => [o.name, o.color === 'w' ? 'White' : 'Black', String(o.games), `${o.wins} / ${o.draws} / ${o.losses}`, pct(o.acc)]))),
    section('Reviewed games', el('ul', { className: 'rows' }, ...games.map(g => el('li', {}, el('button', { disabled: !g.pgn, onclick: () => app.openPgn(g) }, el('b', {}, { win: 'Won', loss: 'Lost', draw: 'Drew' }[g.outcome]), el('span', {}, `${g.color === 'w' ? 'White' : 'Black'} against ${g.opponent}, ${pct(g.accuracy)}`), el('span', {}, day(g.date))))))));
}

function coachReport(id, saved, games) {
  if (!server.user || !app.teacher) return '';
  const body = el('div', { className: 'rich' }), when = el('p', { className: 'wait' });
  const show = r => {
    body.replaceChildren(...(r ? rich(r.text) : []));
    when.textContent = r ? `Written ${day(r.created_at)} from ${r.games} ${r.games === 1 ? 'game' : 'games'}.${games > r.games ? ` ${games - r.games} new since then.` : ''}` : 'Coach Rook reads the numbers on this page and writes you a training plan.';
  };
  const write = el('button', { className: 'go' }, saved ? 'Write a new report' : 'Write my report');
  write.onclick = async () => {
    write.disabled = true;
    when.textContent = 'Writing…';
    try { await server.stream(`players/${id}/report`, {}, t => body.replaceChildren(...rich(t))); when.textContent = ''; }
    catch (e) { show(saved); when.textContent = e.message; }
    write.disabled = false;
  };
  show(saved);
  return section('Coach Rook’s report', when, body, write);
}

function drawAccount() {
  const u = server.user;
  $('account').hidden = !app.server;
  $('where').textContent = u ? 'Saved in your account.' : app.server ? 'Saved in this browser only. Sign in to keep it on every device.' : 'Saved in this browser only.';
  $('sign-form').hidden = !!u;
  $('signed-in').hidden = !u;
  if (u) $('who').textContent = `Signed in as ${u.name} (${u.email})`;
  const n = history.waiting();
  $('move-games').hidden = !n;
  $('move-games').textContent = `Add ${n} ${n === 1 ? 'game' : 'games'} reviewed in this browser`;
}

export async function open() {
  await server.signedIn;
  drawAccount();
  await drawPlayers();
  await drawReport();
}

// at: { findGames(source, username), openFen(fen), openPgn(summary) }
export async function setup(at) {
  app = at;
  $('player-form').onsubmit = async e => {
    e.preventDefault();
    const name = $('player-name').value.trim();
    if (!name) return;
    try { await history.addPlayer($('player-source').value, name); $('player-name').value = ''; say('player-status'); open(); } catch (err) { say('player-status', err.message); }
  };
  let creating = false;
  const mode = on => {
    creating = on;
    $('sign-name-row').hidden = !on;
    $('sign-go').textContent = on ? 'Create account' : 'Sign in';
    $('sign-switch').textContent = on ? 'I already have an account' : 'Create an account';
    $('sign-password').autocomplete = on ? 'new-password' : 'current-password';
  };
  mode(false);
  $('sign-switch').onclick = () => mode(!creating);
  $('sign-form').onsubmit = async e => {
    e.preventDefault();
    const email = $('sign-email').value.trim(), pw = $('sign-password').value;
    $('sign-go').disabled = true;
    say('sign-status', creating ? 'Creating your account…' : 'Signing in…');
    try {
      await (creating ? server.signUp($('sign-name').value.trim(), email, pw) : server.signIn(email, pw));
      $('sign-form').reset();
      say('sign-status');
    } catch (err) { say('sign-status', err.message); }
    $('sign-go').disabled = false;
  };
  $('sign-out').onclick = () => server.signOut().catch(e => say('sign-status', e.message));
  $('move-games').onclick = async () => {
    $('move-games').disabled = true;
    try { await history.moveToAccount(); say('sign-status'); } catch (e) { say('sign-status', e.message); }
    $('move-games').disabled = false;
    open();
  };
  $('delete-form').onsubmit = async e => {
    e.preventDefault();
    try { await server.deleteUser($('delete-password').value); $('delete-form').reset(); say('sign-status', 'Your account and everything in it are deleted.'); } catch (err) { say('sign-status', err.message); }
  };
  server.onUser(() => { chosen = null; if (document.body.dataset.view === 'progress') open(); });
  const s = await server.online;
  app.server = !!s;
  app.teacher = !!s?.teacher;
}
