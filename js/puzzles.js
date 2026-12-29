// The puzzle trainer: Lichess puzzles near your level, and winning shots you missed in your own games.
import { Chess } from '../vendor/chess.js';
import { el, paintBoard, fenSquares, highlight, bindBoard, cellOf } from './board.js';
import { DIFFICULTIES, DEFAULT_RATING, MIN_RATING, MAX_RATING, clampRating, startingRating, targetRating, updateRating } from './rating.js';
import { Stockfish } from './engines.js';
import { winPct, setupProblem } from './review.js';
import { moveSound } from './sounds.js';
import * as history from './history.js';
import * as server from './server.js';

const $ = id => document.getElementById(id);
const LICHESS = 'https://lichess.org/api/puzzle/';
const FRESH = { rating: null, games: 0, wins: 0, streak: 0, best: 0, recent: [] };
const read = (k, d) => { try { return { ...d, ...JSON.parse(localStorage.getItem('review.' + k)) }; } catch { return { ...d }; } };
const write = (k, v) => { try { localStorage.setItem('review.' + k, JSON.stringify(v)); } catch { /* private mode */ } };

const settings = read('puzzle-settings', { difficulty: 'normal', fixed: 1500, from: 'mixed' });
let stats = { ...FRESH };
let mine = [];
const shown = new Set(); // puzzles already seen on this visit

// ---------- where puzzles come from ----------

// Lichess sends the game up to the puzzle. Replay it to get the position to solve.
export function fromLichess({ game, puzzle }) {
  try {
    const c = new Chess();
    for (const t of game.pgn.split(/\s+/)) if (t && !/^\d+\.+$/.test(t) && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t)) c.move(t.replace(/^\d+\.+/, ''));
    const fits = () => { try { const t = new Chess(c.fen()); puzzle.solution.forEach(u => t.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] })); return true; } catch { return false; } };
    if (!puzzle.solution?.length) return null;
    if (!fits()) { c.undo(); if (!fits()) return null; }
    const last = c.history({ verbose: true }).at(-1);
    return { id: 'li-' + puzzle.id, fen: c.fen(), last: last ? last.from + last.to : '', moves: puzzle.solution, rating: clampRating(puzzle.rating), themes: puzzle.themes ?? [], url: `https://lichess.org/training/${encodeURIComponent(puzzle.id)}` };
  } catch { return null; }
}

// Missed wins from reviewed games, as one-move puzzles.
export function fromGames(games) {
  const out = new Map();
  for (const { myElo, mistakes } of games) for (const m of mistakes ?? []) {
    if (!m.best || !/^missed-/.test(m.kind) || m.loss < 10) continue;
    try {
      if (setupProblem(m.fen)) continue;
      const mv = new Chess(m.fen).move(m.best), id = `my-${m.fen}`;
      out.set(id, { id, fen: m.fen, last: '', moves: [mv.lan], rating: clampRating((myElo ?? DEFAULT_RATING) + (m.kind === 'missed-mate' ? 0 : 100) + Math.min(150, m.loss * 3)), themes: [m.kind === 'missed-mate' ? 'missedMate' : 'missedTactic'], mine: true });
    } catch { /* skip a position that cannot be read */ }
  }
  return [...out.values()];
}

let stock = [], pausedUntil = 0;
async function lichess(target) {
  const near = () => stock.filter(p => !shown.has(p.id)).sort((a, b) => Math.abs(a.rating - target) - Math.abs(b.rating - target))[0];
  const p = near();
  if (p && Math.abs(p.rating - target) < 150) return p;
  if (Date.now() < pausedUntil) { if (p) return p; throw new Error('Lichess is asking us to slow down. Try again in a minute.'); }
  // Without a Lichess account, the levels are relative to 1500.
  const level = Object.entries({ easiest: 900, easier: 1200, normal: 1500, harder: 1800, hardest: 2100 }).sort((a, b) => Math.abs(a[1] - target) - Math.abs(b[1] - target))[0][0];
  try {
    const r = await fetch(`${LICHESS}batch/mix?nb=15&difficulty=${level}`);
    if (r.status === 429) pausedUntil = Date.now() + 60000;
    if (!r.ok) throw new Error(r.status === 429 ? 'Lichess is asking us to slow down. Try again in a minute.' : `Lichess answered with an error (${r.status}).`);
    const have = new Set(stock.map(x => x.id));
    stock.push(...((await r.json()).puzzles ?? []).map(fromLichess).filter(x => x && !have.has(x.id)));
    stock = stock.slice(-120);
  } catch (e) {
    if (!near()) throw e instanceof TypeError ? new Error('Lichess did not answer. Check your connection and try again.') : e;
  }
  const next = near();
  if (!next) throw new Error('Lichess sent no new puzzles. Try again in a moment.');
  return next;
}

function pickMine(target) {
  const done = new Set(stats.recent.map(a => a.id));
  const left = mine.filter(p => !shown.has(p.id) && !done.has(p.id));
  return left.sort((a, b) => Math.abs(a.rating - target) - Math.abs(b.rating - target))[0];
}

// ---------- solving ----------

let p = null, fen, last = '', step = 0, picked = null, state = 'loading', message = '', hint = '', delta = null;
let failed = false, reported = false, timers = [], engine = null, badge = null, asked = 0;
const after = (ms, f) => timers.push(setTimeout(f, ms));
const clear = () => { timers.forEach(clearTimeout); timers = []; };
const rating = () => stats.rating ?? DEFAULT_RATING;
const target = () => targetRating(rating(), settings.difficulty, stats.recent.map(a => a.solved), settings.fixed);

async function next() {
  clear();
  const run = ++asked;
  engine?.stop();
  p = null; picked = null; badge = null; hint = ''; delta = null; failed = reported = false;
  state = 'loading'; message = 'Finding a puzzle for you…';
  draw();
  try {
    const t = target();
    let q = settings.from === 'mine' || (settings.from === 'mixed' && Math.random() < .25) ? pickMine(t) : null;
    if (!q && settings.from === 'mine') throw new Error(mine.length ? 'You have done every puzzle from your games. Review more games to get new ones.' : 'No puzzles from your games yet. Review some of your games: every winning shot you missed becomes a puzzle here.');
    q ??= await lichess(t);
    if (run !== asked) return;
    p = q;
    shown.add(p.id);
    restart();
  } catch (e) {
    if (run !== asked) return;
    state = 'error'; message = e.message;
    draw();
  }
}

function restart() {
  clear();
  ({ fen, last } = p);
  step = 0; picked = null; badge = null; hint = '';
  state = 'solving';
  message = `${fen.split(' ')[1] === 'w' ? 'White' : 'Black'} to move. Find the best move.`;
  draw();
}

function put(uci) {
  const c = new Chess(fen), m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  moveSound(m.san);
  fen = c.fen(); last = uci; picked = null;
  return c;
}

function report(solved) {
  if (reported) return;
  reported = true;
  if (stats.recent.some(a => a.id === p.id)) return; // only the first try counts
  const was = rating(), now = updateRating(was, p.rating, solved, stats.games), streak = solved ? stats.streak + 1 : 0;
  delta = Math.round(now) - Math.round(was);
  stats = { rating: now, games: stats.games + 1, wins: stats.wins + (solved ? 1 : 0), streak, best: Math.max(stats.best, streak), recent: [{ id: p.id, solved, rating: Math.round(now), puzzle: p.rating }, ...stats.recent].slice(0, 30) };
  keep();
}
function keep() {
  if (server.user) server.savePuzzles(stats).catch(e => { message = `Your rating could not be saved: ${e.message}`; draw(); });
  else write('puzzles', stats);
}
const miss = () => { if (!failed) { failed = true; report(false); } };

function accept(mate) {
  badge = 'best'; hint = '';
  step++;
  if (step >= p.moves.length || mate) {
    state = 'solved';
    message = failed ? 'Solved, with some help.' : 'Correct! Puzzle solved.';
    if (!failed) report(true);
  } else {
    state = 'waiting'; message = 'Good. Keep going.';
    after(450, () => { put(p.moves[step++]); badge = null; state = 'solving'; draw(); });
  }
  draw();
}

function reject(before, was) {
  badge = 'mistake'; state = 'waiting'; message = 'That’s not it. Try again, or ask for a hint.';
  miss();
  draw();
  after(800, () => { fen = before; last = was; badge = null; state = 'solving'; draw(); });
}

async function play(uci) {
  const q = p, before = fen, was = last, want = p.moves[step];
  const mate = put(uci).isCheckmate();
  if (uci === want || mate) { accept(mate); return; }
  if (!p.mine) { reject(before, was); return; }
  // In your own games another move may win just as well, so ask Stockfish.
  state = 'waiting'; message = 'Checking your move with Stockfish…';
  draw();
  try {
    if (!engine || engine.dead) engine = new Stockfish('lite');
    const c = new Chess(before), white = c.turn() === 'w';
    c.move({ from: want.slice(0, 2), to: want.slice(2, 4), promotion: want[4] });
    const win = async f => { const r = await engine.go(f, 'depth 14'); const v = r?.pvs[0] ? winPct(r.pvs[0]) : 50; return white ? v : 100 - v; };
    const mineWins = await win(fen), best = await win(c.fen());
    if (q !== p || state !== 'waiting') return;
    if (mineWins >= 70 && mineWins >= best - 6) accept(false); else reject(before, was);
  } catch { if (q === p) reject(before, was); }
}

function solution() {
  miss();
  clear();
  const c = new Chess(p.fen);
  for (const u of p.moves.slice(0, step)) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
  fen = c.fen();
  state = 'shown'; message = 'Here is the solution.'; badge = null; hint = '';
  p.moves.slice(step).forEach((u, i) => after(500 + i * 700, () => { put(u); draw(); }));
  draw();
}

// ---------- drawing ----------

const THEMES = { mateIn1: 'Mate in 1', mateIn2: 'Mate in 2', mateIn3: 'Mate in 3', mateIn4: 'Mate in 4', mateIn5: 'Mate in 5', missedTactic: 'Missed in your game', missedMate: 'Missed mate in your game' };
const DULL = new Set(['short', 'long', 'veryLong', 'oneMove', 'master', 'masterVsMaster', 'superGM']);
const theme = t => THEMES[t] ?? t.replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase().replace(/^./, c => c.toUpperCase());
let analyse;

const button = (text, onclick, props) => el('button', { onclick, ...props }, text);

function draw() {
  const b = $('puzzle-board'), black = p?.fen.split(' ')[1] === 'b';
  paintBoard(b, fenSquares(p ? fen : '8/8/8/8/8/8/8/8'), black);
  if (p) {
    highlight(b, fen, last, picked);
    if (badge && last) cellOf(b, last.slice(2, 4)).append(el('span', { className: 'mark ' + badge }, badge === 'best' ? '✓' : '✕'));
    if (hint) cellOf(b, hint).classList.add('sel');
  }
  const over = state === 'solved' || state === 'shown', busy = state === 'loading' || state === 'waiting';
  $('puzzle-rating').replaceChildren(String(Math.round(rating())), delta ? el('small', { className: delta > 0 ? 'up' : 'down' }, delta > 0 ? `+${delta}` : `−${-delta}`) : '');
  $('puzzle-level').textContent = p ? (over || failed ? `Puzzle rating ${p.rating}` : 'Puzzle rating hidden until you answer') : '';
  $('puzzle-message').textContent = message;
  $('puzzle-message').className = state === 'solved' ? 'good' : state === 'error' || badge === 'mistake' ? 'bad' : '';
  $('puzzle-buttons').replaceChildren(...(over || state === 'error' ? [
    button(state === 'error' ? 'Try again' : 'Next puzzle', next, { className: 'go' }),
    ...(over ? [button('Retry', restart), button('Analyse', () => analyse(p.fen, black))] : []),
  ] : [
    button('Hint', () => { miss(); hint = p.moves[step].slice(0, 2); message = 'Move the highlighted piece.'; draw(); }, { disabled: busy }),
    button('Solution', solution, { disabled: busy }),
    button('Skip', next, { disabled: state === 'loading' }),
  ]));
  $('puzzle-themes').replaceChildren(...(over ? [...p.themes.filter(t => !DULL.has(t)).map(t => el('span', {}, theme(t))), p.url ? el('a', { href: p.url, target: '_blank', rel: 'noopener' }, 'View on Lichess') : ''] : []).filter(Boolean));
  $('puzzle-recent').replaceChildren(...stats.recent.slice(0, 20).reverse().map(a => el('i', { className: a.solved ? 'ok' : 'no', title: `${a.solved ? 'Solved' : 'Missed'}, puzzle ${a.puzzle}, you ${a.rating}` })));
  $('puzzle-stats').textContent = stats.games ? `${stats.games} played, ${Math.round(100 * stats.wins / stats.games)}% solved, streak ${stats.streak}, best ${stats.best}` : 'Your rating moves with every first try.';
  $('puzzle-fixed-row').hidden = settings.difficulty !== 'custom';
}

async function loadMine() {
  try { mine = fromGames(await history.mistakes()); } catch { mine = []; }
}

async function loadStats() {
  await loadMine();
  if (server.user) {
    try { stats = { ...FRESH, ...(await server.puzzles()).stats }; } catch { stats = { ...FRESH }; }
  } else stats = read('puzzles', FRESH);
  if (stats.rating == null) { // start from the rating in your reviewed games
    try {
      const elos = (await history.mistakes()).map(g => g.myElo).filter(Boolean);
      if (elos.length) stats.rating = startingRating(elos.reduce((a, b) => a + b, 0) / elos.length);
    } catch { /* keep the default */ }
  }
}

let started = false;
export async function open() {
  await server.signedIn;
  if (!started) { started = true; await loadStats(); next(); }
  else { await loadMine(); draw(); }
}

export function setup(onAnalyse) {
  analyse = onAnalyse;
  bindBoard($('puzzle-board'), { fen: () => fen, picked: () => picked, pick: s => { picked = s; draw(); }, play, locked: () => state !== 'solving' });
  $('puzzle-difficulty').replaceChildren(...DIFFICULTIES.map(d => el('option', { value: d.id }, d.id === 'normal' ? 'Normal, adapts to you' : d.label)));
  $('puzzle-difficulty').value = settings.difficulty;
  $('puzzle-from').value = settings.from;
  $('puzzle-fixed').value = settings.fixed;
  const change = () => { write('puzzle-settings', settings); if (reported || !p || state === 'error') draw(); else if (!failed) next(); };
  $('puzzle-difficulty').onchange = e => { settings.difficulty = e.target.value; change(); };
  $('puzzle-from').onchange = e => { settings.from = e.target.value; change(); };
  $('puzzle-fixed').onchange = e => { settings.fixed = clampRating(+e.target.value || 1500); e.target.value = settings.fixed; change(); };
  $('puzzle-set').onsubmit = e => {
    e.preventDefault();
    const v = +$('puzzle-own').value;
    if (v < MIN_RATING || v > MAX_RATING) return;
    stats.rating = clampRating(v); delta = null; $('puzzle-own').value = '';
    keep(); draw();
  };
  server.onUser(() => { if (started) loadStats().then(next); });
}
