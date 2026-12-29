import { Chess } from '../vendor/chess.js';
import { Stockfish, ask, onDownload } from './engines.js';
import { winPct, showScore, LABELS, isError, judge, gameAccuracy, playLine, numbered, explain, humanNote, splitPgn, tag, sideName, setupProblem, isSacrifice } from './review.js';
import { el, pieceImg, squareIndex, cellOf, paintBoard, fenSquares, highlight, bindBoard } from './board.js';
import { playMoveFx, isMoveFx } from './fx.js';
import { sounds, moveSound, isMuted, setMuted } from './sounds.js';
import { summarizeGame } from './profile.js';
import * as history from './history.js';
import * as coach from './coach.js';
import * as puzzles from './puzzles.js';
import * as progress from './progress.js';
import { toCanvas, findBoard, readSquares } from './picture.js';

const $ = id => document.getElementById(id);
const svg = (name, attrs) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
};
const store = {
  get(k) { try { return localStorage.getItem('review.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('review.' + k, v); } catch { /* private mode */ } },
};
const say = (text = '', ...links) => $('status').replaceChildren(text, ...links);

const EXAMPLE = `[Event "Paris Opera"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Date "1858.??.??"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

let game, cur, flipped = false, picked = null, paused = false, open = null;
let reveal = 'after', peeked = null; // when to show the best move, and the position where it was asked for early

// ---------- the game tree ----------

function makeNode(parent, san, uci, fen) {
  const n = { parent, san, uci, fen, kids: [], ply: parent ? parent.ply + 1 : 0, ladder: null, maia: {} };
  const c = new Chess(fen);
  n.legal = c.moves().length;
  n.check = c.isCheck();
  if (c.isCheckmate()) n.ev = { depth: 99, pvs: [c.turn() === 'w' ? { mate: -1, over: '0–1' } : { mate: 1, over: '1–0' }] };
  else if (n.legal === 0 || c.isInsufficientMaterial()) n.ev = { depth: 99, pvs: [{ cp: 0, over: '½' }] };
  n.over = !!n.ev;
  return n;
}

let openings = {};
fetch(new URL('../data/openings.json', import.meta.url)).then(r => r.json()).then(d => { openings = d; later(); }).catch(() => {});
const bookKey = n => (n.key ??= n.fen.split(' ').slice(0, 4).join(' '));
function inBook(n) { // known moves all the way from the start
  for (; n.parent; n = n.parent) if (!openings[bookKey(n.parent)]?.split(' ').includes(n.uci)) return false;
  return true;
}

function verdict(n) {
  const p = n.parent;
  if (!p?.ev || !n.ev) return null;
  if (n.verdict && n.verdict.from === p.ev && n.verdict.to === n.ev && n.verdict.book === openings) return n.verdict;
  const last = p.parent && verdict(p)?.label;
  const captured = p.parent && /x/.test(p.san);
  n.verdict = judge(p.ev, n.ev, n.uci, p.fen.split(' ')[1] === 'w', {
    legal: p.legal,
    check: p.check,
    book: inBook(n),
    sacrifice: () => (n.sacrifice ??= isSacrifice(p.fen, n.uci)),
    recapture: captured && p.uci.slice(2, 4) === n.uci.slice(2, 4),
    slip: last === 'mistake' || last === 'blunder',
  });
  return Object.assign(n.verdict, { from: p.ev, to: n.ev, book: openings });
}

const mark = label => el('span', { className: 'mark ' + label, title: LABELS[label][0] }, LABELS[label][1]);

function loadPgn(pgn, me, source) {
  const c = new Chess();
  c.loadPgn(pgn);
  const h = c.getHeaders();
  const clocks = new Map(c.getComments().map(x => [x.fen, /\[%clk ([\d:.]+)\]/.exec(x.comment)?.[1]]));
  const history = c.history({ verbose: true });
  const root = makeNode(null, '', '', history[0]?.before ?? c.fen());
  const main = [root];
  for (const m of history) {
    const n = makeNode(main.at(-1), m.san, m.from + m.to + (m.promotion ?? ''), m.after);
    n.clock = clocks.get(m.after)?.replace(/^0:/, '').replace(/\.\d+$/, '');
    main.at(-1).kids.push(n);
    main.push(n);
  }
  const elo = k => { const v = parseInt(h[k]); return v > 0 ? v : null; };
  start({
    root, main,
    names: { w: h.White && h.White !== '?' ? h.White : 'White', b: h.Black && h.Black !== '?' ? h.Black : 'Black' },
    elo: { w: elo('WhiteElo'), b: elo('BlackElo') },
    result: h.Result && h.Result !== '*' ? h.Result.replaceAll('1/2', '½') : '',
    headers: h, pgn, me: null,
    source: source ?? (/chess\.com/i.test(h.Site + h.Link) ? 'chesscom' : /lichess\.org/i.test(h.Site) ? 'lichess' : 'pgn'),
  });
  const is = k => !!me && (h[k] ?? '').toLowerCase() === me.toLowerCase();
  game.me = is('White') ? 'w' : is('Black') ? 'b' : null;
  flipped = game.me === 'b';
  select(root);
}

function loadFen(fen) {
  const c = new Chess(fen), problem = setupProblem(fen);
  if (problem) throw new Error(problem);
  const root = makeNode(null, '', '', c.fen());
  start({ root, main: [root], names: { w: 'White', b: 'Black' }, elo: { w: null, b: null }, result: '' });
  flipped = c.turn() === 'b';
  select(root);
}

function start(g) {
  game = g;
  open = null;
  view('review');
  coach.newGame();
  $('setup').hidden = true;
  $('review').hidden = false;
  const own = g.elo.w || g.elo.b;
  const saved = store.get('rating');
  $('rating').replaceChildren(
    ...(own ? [el('option', { value: 'own' }, `Players’ own (${g.elo.w ?? '?'} / ${g.elo.b ?? '?'})`)] : []),
    ...Array.from({ length: 11 }, (_, i) => el('option', { value: 600 + i * 200 }, String(600 + i * 200))));
  $('rating').value = own ? 'own' : saved ?? '1400';
  runPass();
  runMaia();
}

const pathTo = n => { const p = []; for (; n; n = n.parent) p.unshift(n); return p; };

function play(uci) {
  let n = cur.kids.find(k => k.uci === uci);
  if (!n) {
    const c = new Chess(cur.fen);
    let m;
    try { m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return; }
    n = makeNode(cur, m.san, uci, c.fen());
    cur.kids.push(n);
  }
  select(n);
}

function select(n) {
  const forward = cur && n.parent === cur; // a step forward, or a move just played
  cur = n;
  picked = null;
  toPlay = forward && !document.hidden ? n : null;
  if (forward) moveSound(n.san);
  draw(true);
  think();
  askLadder();
}

// ---------- Stockfish ----------

let live = null, liveKind = null, pool = [], pass = 0;

function think() {
  if (document.body.dataset.view !== 'review') return;
  live?.stop();
  if (live?.dead) live = null;
  if (paused || cur.over) return;
  if (!live) {
    liveKind = $('strength').value;
    live = new Stockfish(liveKind, liveKind === 'full' ? 128 : 64);
    if (liveKind === 'full') say('Downloading the full-strength engine (99 MB)…');
    const mine = live;
    live.ready.then(() => { if (mine === live && liveKind === 'full') say('Full-strength Stockfish is ready.'); },
      e => { if (mine === live) say(`Stockfish could not start: ${e.message}`); });
  }
  const node = cur, engine = live;
  engine.go(node.fen, 'depth 32 movetime 30000', {
    lines: 3,
    cancelled: () => cur !== node || paused || engine !== live,
    onInfo: info => {
      if (info.depth < 8) return;
      node.live = info;
      if (!node.ev || info.depth >= node.ev.depth) node.ev = info;
      if (cur === node) later();
    },
  });
}

async function runPass() {
  const id = ++pass, g = game;
  pool.forEach(e => e.quit());
  pool = [];
  const all = g.main.filter(n => !n.over);
  if (g.main.length < 2) { $('progress').hidden = true; return; }
  const how = $('speed').value, depth = how[0] === 'd' ? +how.slice(1) : 0, ms = +how;
  const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 2, all.length));
  const engines = pool = Array.from({ length: count }, () => new Stockfish('lite', 32));
  const search = async (todo, limit, text) => {
    let next = 0, done = 0;
    const show = () => {
      $('progress').hidden = done >= todo.length;
      $('progress').firstElementChild.style.width = 100 * done / todo.length + '%';
      $('progress').lastElementChild.textContent = text(done, todo.length);
    };
    show();
    await Promise.all(engines.map(async e => {
      while (id === pass && next < todo.length) {
        const n = todo[next++];
        const r = await e.go(n.fen, limit, { lines: 2, cancelled: () => id !== pass });
        if (id !== pass) return;
        if (r?.pvs.length && (!n.ev || r.depth >= n.ev.depth)) n.ev = r;
        done++;
        show();
        later();
      }
    }));
  };
  try {
    await search(all, depth ? `depth ${depth} movetime 20000` : `movetime ${ms}`, (k, of) => `Reviewed ${k} of ${of} positions`);
    // A big swing is either a real mistake or a search that was too short, so look again for longer.
    const swings = new Set();
    g.main.forEach((n, i) => {
      if (i && Math.abs(winPct(n.ev?.pvs[0]) - winPct(n.parent.ev?.pvs[0])) >= 8) for (const x of [n.parent, n]) if (!x.over) swings.add(x);
    });
    if (id === pass && swings.size) await search([...swings], depth ? `depth ${depth + 2} movetime 20000` : `movetime ${ms * 3}`, (k, of) => `Double-checking the big moments, ${k} of ${of}`);
  } catch (e) { if (id === pass) say(`Stockfish could not start: ${e.message}`); }
  if (id === pass) { engines.forEach(e => e.quit()); pool = []; g.reviewed = g.main.every(n => n.ev); saveReview(g); later(); }
}

// ---------- my progress ----------

const accuracy = main => gameAccuracy(main.map(n => winPct(n.ev.pvs[0])), main[0].fen.split(' ')[1] === 'w');

// A game reviewed to the end goes to the page "My progress", once we know which side was yours.
async function saveReview(g) {
  if (!g.reviewed || !g.me || g.saved) return;
  const h = g.headers, name = g.names[g.me];
  g.saved = 'saving';
  try {
    const link = [h.Link, h.Site].find(x => /^https?:/.test(x ?? ''));
    const key = link ?? [h.UTCDate ?? h.Date, h.White, h.Black, g.main.map(n => n.uci).join('')].join('|').slice(0, 200);
    await history.saveReview(g.source, name, summarizeGame({ main: g.main, verdict, headers: h, color: g.me, accuracy: accuracy(g.main), key, pgn: g.pgn.length < 15000 ? g.pgn : undefined }));
    g.saved = `Saved to My progress for ${name}.`;
  } catch (e) { g.saved = `This review could not be saved: ${e.message}`; }
  later();
}

function whoseGame() {
  const g = game;
  if (g.example) return '';
  if (g.me) return el('p', { className: 'wait' }, g.saved && g.saved !== 'saving' ? g.saved : 'Saving…');
  const mine = s => el('button', { onclick: () => { g.me = s; saveReview(g); later(); } }, g.names[s]);
  return el('div', { className: 'row ask' }, el('span', {}, 'Which side were you? Your game is then added to My progress.'), mine('w'), mine('b'));
}

// ---------- Maia ----------

let maiaError = '', maiaLoad = '', maiaRun = 0;
onDownload.add(({ progress, got, total }) => {
  if (progress !== 'maia') return;
  maiaLoad = `Downloading Maia, ${(got / 1e6).toFixed(0)}${total ? ` of ${(total / 1e6).toFixed(0)}` : ''} MB`;
  later();
});

function ratings(node) {
  const v = $('rating').value, white = node.fen.split(' ')[1] === 'w';
  if (v !== 'own') return { self: +v, oppo: +v };
  const w = game.elo.w ?? game.elo.b, b = game.elo.b ?? game.elo.w;
  return white ? { self: w, oppo: b } : { self: b, oppo: w };
}
const rKey = r => r.self + '/' + r.oppo;
const maiaItem = (n, r) => ({ fens: pathTo(n).slice(-8).map(x => x.fen), ...r });
const human = n => n.maia[rKey(ratings(n))];

async function runMaia(nodes) {
  const id = ++maiaRun;
  const todo = (nodes ?? game.main).filter(n => !n.over && !human(n));
  try {
    for (let i = 0; i < todo.length; i += 8) {
      const part = todo.slice(i, i + 8), rs = part.map(ratings);
      const out = await ask('maia', part.map((n, j) => maiaItem(n, rs[j])));
      part.forEach((n, j) => { n.maia[rKey(rs[j])] = out[j]; });
      maiaLoad = maiaError = '';
      later();
      if (id !== maiaRun) return;
    }
  } catch (e) { maiaError = `Maia could not run: ${e.message}`; later(); }
}

const LADDER = Array.from({ length: 11 }, (_, i) => 600 + i * 200);
let ladderTimer;
function askLadder() {
  clearTimeout(ladderTimer);
  const n = cur.parent;
  if (!n) return;
  ladderTimer = setTimeout(async () => {
    try {
      if (!human(n)) {
        const r = ratings(n);
        n.maia[rKey(r)] = (await ask('maia', [maiaItem(n, r)]))[0];
        later();
      }
      n.ladder ??= await ask('maia', LADDER.map(v => maiaItem(n, { self: v, oppo: v })));
      later();
    } catch { /* runMaia reports the problem */ }
  }, 180);
}

// ---------- drawing ----------

let queued = false;
function later() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; if (game) draw(); });
}

const cell = s => cellOf($('board'), s);
const hidden = n => reveal === 'after' && !n.over && peeked !== n;

let stopFx = null, toPlay = null;
function drawBoard() {
  const b = $('board');
  stopFx?.();
  stopFx = null;
  paintBoard(b, fenSquares(cur.fen), flipped);
  highlight(b, cur.fen, cur.uci, picked);
  b.append(el('div', { className: 'fx-layer fx-under' }), svg('svg', { viewBox: '0 0 8 8', id: 'arrows' }), el('div', { className: 'fx-layer fx-stage' }));
}

// Brilliant and great moves get a one-second effect, once Stockfish is sure enough of the mark.
function drawFx() {
  const n = toPlay, label = n && n === cur && verdict(n)?.label;
  if (!label || !(game.reviewed && game.main.includes(n)) && Math.min(n.ev.depth, n.parent.ev.depth) < 14) return;
  toPlay = null;
  if (!isMoveFx(label)) return;
  const b = $('board'), to = cell(n.uci.slice(2, 4)), piece = to.querySelector('.piece');
  let i = squareIndex(n.uci.slice(2, 4));
  if (flipped) i = 63 - i;
  stopFx?.();
  stopFx = playMoveFx({ kind: label, board: b, piece, img: piece.querySelector('img'), stage: b.querySelector('.fx-stage'), under: b.querySelector('.fx-under'), col: i & 7, row: i >> 3, knock: !picked, done: () => { stopFx?.(); stopFx = null; } });
  sounds[label]();
}

// Lines worth an arrow: the best one, then others nearly as good, each fainter.
const ARROWS = [{ opacity: .95, w: .1 }, { opacity: .5, w: .075 }, { opacity: .32, w: .06 }];
function goodLines(n) {
  const info = n.live ?? n.ev, white = n.fen.split(' ')[1] === 'w';
  if (n.over || !info?.pvs[0]?.pv) return [];
  const own = l => (white ? winPct(l) : 100 - winPct(l));
  return info.pvs.map((l, i) => (i < 3 && l.pv && own(info.pvs[0]) - own(l) < 5 ? { ...l, i } : null)).filter(Boolean);
}

function drawArrow() {
  const host = $('arrows'), v = verdict(cur);
  if (!host) return;
  host.replaceChildren();
  const old = $('board').querySelector('.mark');
  if (!v || !old?.classList.contains(v.label)) { // keep a mark that is still right, it may be moving
    old?.remove();
    if (v) cell(cur.uci.slice(2, 4)).append(mark(v.label));
  }
  if (picked) return;
  const p = s => { let i = squareIndex(s); if (flipped) i = 63 - i; return [(i & 7) + .5, (i >> 3) + .5]; };
  const from = hidden(cur) ? cur.parent : cur; // after a move, show what was best instead of it
  if (!from) return;
  for (const { pv: [uci], i } of goodLines(from).filter(l => from === cur || l.pv[0] !== cur.uci).reverse()) { // strongest last, so it lies on top
    const { opacity, w } = ARROWS[i];
    const [x1, y1] = p(uci.slice(0, 2)), [x2, y2] = p(uci.slice(2, 4));
    const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len;
    const at = (f, s) => `${x1 + ux * f - uy * s},${y1 + uy * f + ux * s}`;
    const h = len - .08, n = h - w * 4;
    host.append(svg('polygon', { points: [at(.25, w), at(n, w), at(n, w * 2.7), at(h, 0), at(n, -w * 2.7), at(n, -w), at(.25, -w)].join(' '), fill: '#0a3fd0', opacity, stroke: '#fff', 'stroke-width': .035, 'stroke-linejoin': 'round' }));
  }
}

function moveButton(n, text) {
  const v = verdict(n), bad = v && isError(v.label);
  const b = el('button', { className: n === cur ? 'on' : '', title: v ? LABELS[v.label][0] : '' },
    el('span', { className: bad ? v.label : '' }, text), v ? mark(v.label) : '',
    n.ev ? el('small', {}, showScore(n.ev.pvs[0])) : '');
  b.onclick = () => select(n);
  return b;
}

function drawMoves(scroll) {
  const host = $('moves'), top = host.scrollTop, rows = [];
  const side = k => { // a variation, as one flowing line
    const out = [];
    const walk = (n, first) => {
      out.push(moveButton(n, first || n.parent.fen.split(' ')[1] === 'w' ? numbered(n.parent.fen, n.san) : n.san));
      n.kids.slice(1).forEach(x => { out.push('('); walk(x, true); out.push(')'); });
      if (n.kids[0]) walk(n.kids[0], n.kids.length > 1);
    };
    walk(k, true);
    return el('div', { className: 'var' }, ...out);
  };
  const { main } = game;
  let vars = [];
  const flush = () => { rows.push(...vars); vars = []; };
  for (let i = 1; i < main.length; i++) {
    const [, turn, , , , no] = main[i - 1].fen.split(' ');
    if (turn === 'w' || i === 1) {
      rows.push(el('span', {}, no + '.'));
      if (turn === 'b') rows.push(el('span', {}, '…'));
    }
    rows.push(moveButton(main[i], main[i].san));
    main[i - 1].kids.filter(k => k !== main[i]).forEach(k => vars.push(side(k)));
    if (turn === 'b') flush();
    else if (i === main.length - 1) rows.push(el('span'));
  }
  main.at(-1).kids.forEach(k => vars.push(side(k)));
  flush();
  host.replaceChildren(...rows);
  if (!rows.length) host.append(el('p', { className: 'wait', style: 'grid-column:1/-1' }, 'Play a move on the board to explore this position.'));
  host.scrollTop = top;
  const on = host.querySelector('.on');
  if (scroll && on) {
    const y = on.offsetTop;
    if (y < host.scrollTop + 30 || y > host.scrollTop + host.clientHeight - 70) host.scrollTop = y - host.clientHeight / 2;
  }
}

function lineButtons(fen, pv, from, max = 10) {
  let at = fen;
  return playLine(fen, pv, max).map((m, i) => {
    const text = i === 0 || at.split(' ')[1] === 'w' ? numbered(at, m.san) : m.san;
    at = m.fen;
    const b = el('button', {}, text);
    b.onclick = () => { cur = from; pv.slice(0, i + 1).forEach((u, j) => { if (j < i) quiet(u); else play(u); }); };
    return b;
  });
}
function quiet(uci) { // step through a line without redrawing at every move
  let n = cur.kids.find(k => k.uci === uci);
  if (!n) {
    const c = new Chess(cur.fen);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    n = makeNode(cur, m.san, uci, c.fen());
    cur.kids.push(n);
  }
  cur = n;
}

function drawNote() {
  const host = $('note'), v = verdict(cur);
  if (!cur.parent) {
    host.replaceChildren(el('h2', {}, game.main.length > 1 ? `${game.names.w} against ${game.names.b}` : 'Your position'),
      el('p', {}, game.main.length > 1 ? 'Step through the moves with the arrow keys, or go straight to the next mistake.' : 'Play moves on the board to test ideas. Stockfish’s best lines are below.'));
    return;
  }
  const title = el('h2', {}, numbered(cur.parent.fen, cur.san));
  if (!v) { host.replaceChildren(title, el('p', {}, 'Stockfish is looking at this move…')); return; }
  title.append(' ', mark(v.label), ' ', el('span', { className: v.label }, LABELS[v.label][0].toLowerCase()));
  const kids = [title, el('p', {}, explain(cur.parent, { ...cur, verdict: v }).join(' '))];
  const best = cur.parent.ev.pvs[0]?.pv;
  if (isError(v.label) && best) {
    const m = human(cur.parent);
    if (m) kids.push(el('p', {}, humanNote(m.moves[cur.uci] ?? 0, m.moves[best[0]] ?? 0, ratings(cur.parent).self)));
    const line = el('div', { id: 'better' }, el('b', {}, 'Better: '), ...lineButtons(cur.parent.fen, best, cur.parent, 8));
    kids.push(line);
  }
  host.replaceChildren(...kids);
}

function drawLines() {
  const info = cur.live ?? cur.ev;
  $('depth').textContent = cur.over ? '' : info ? `depth ${info.depth}` : 'starting…';
  if (cur.over) { $('pvs').replaceChildren(el('li', {}, el('b', {}, cur.ev.pvs[0].over), el('span', { className: 'wait' }, 'The game ends here.'))); return; }
  if (hidden(cur)) {
    $('pvs').replaceChildren(el('li', { className: 'secret' }, el('span', { className: 'wait' }, 'Hidden until you move, so you can look for the best move first.'), el('button', { onclick: () => { peeked = cur; later(); } }, 'Show it now')));
    return;
  }
  const drawn = goodLines(cur);
  $('pvs').replaceChildren(...(info?.pvs ?? []).map((l, i) => {
    const li = el('li', { className: open === i ? 'open' : '' }, el('b', {}, el('i', { style: `opacity:${drawn.some(d => d.i === i) ? ARROWS[i].opacity : 0}` }), showScore(l)), el('div', {}, ...lineButtons(cur.fen, l.pv, cur, open === i ? 24 : 10)));
    li.firstChild.title = 'Show the whole line';
    li.firstChild.style.cursor = 'pointer';
    li.firstChild.onclick = () => { open = open === i ? null : i; drawLines(); };
    return li;
  }));
}

function drawHuman() {
  const n = cur.parent ?? cur, m = human(n), host = $('human');
  const [, turn, , , , no] = n.fen.split(' ');
  $('maia').querySelector('h2').textContent = `What humans play as ${sideName(turn === 'w')}, move ${no}`;
  $('ladder').hidden = !(cur.parent && n.ladder);
  if (!m) { host.replaceChildren(el('p', { className: 'wait' }, maiaError || maiaLoad || 'Maia is thinking…')); return; }
  const best = n === cur && hidden(n) ? null : n.ev?.pvs[0]?.pv?.[0], played = cur.parent ? cur.uci : null;
  const all = Object.entries(m.moves);
  const show = all.slice(0, 5);
  for (const u of [played, best]) if (u && !show.some(s => s[0] === u) && m.moves[u] !== undefined) show.push([u, m.moves[u]]);
  show.sort((a, b) => b[1] - a[1]);
  const top = show[0][1];
  host.replaceChildren(...show.map(([u, p]) => {
    const san = playLine(n.fen, [u])[0]?.san ?? u;
    const what = u === best && u === played ? 'played, best' : u === best ? 'best' : u === played ? 'played' : '';
    const bar = el('i');
    bar.style.width = 100 * p / top + '%';
    const b = el('button', { className: `human ${u === best ? 'b' : u === played ? 'p' : ''}` }, el('span', { style: 'text-align:left;font-weight:600' }, san, el('small', {}, what)), bar, el('span', {}, p < .01 ? '<1%' : Math.round(p * 100) + '%'));
    b.onclick = () => { cur = n; play(u); };
    return b;
  }));
  if (!$('ladder').hidden) drawLadder(n, played, best);
}

function chartFrame(s, w, h) { s.setAttribute('viewBox', `0 0 ${w} ${h}`); s.replaceChildren(); }

function hover(s, tip, count, xOf, text, onPick) {
  let line;
  const at = e => {
    const r = s.getBoundingClientRect(), x = e.clientX - r.left;
    let k = 0;
    for (let i = 1; i < count; i++) if (Math.abs(xOf(i) - x) < Math.abs(xOf(k) - x)) k = i;
    return k;
  };
  s.onpointermove = e => {
    const k = at(e), x = xOf(k), w = s.clientWidth;
    line?.remove();
    line = svg('line', { x1: x, x2: x, y1: 0, y2: s.viewBox.baseVal.height - (onPick ? 0 : 20), stroke: 'var(--dim)', 'stroke-width': 1 });
    s.append(line);
    tip.hidden = false;
    tip.textContent = text(k);
    tip.style.top = s.offsetTop - 30 + 'px';
    tip.style.left = s.offsetLeft + Math.max(0, Math.min(w - tip.offsetWidth, x - tip.offsetWidth / 2)) + 'px';
  };
  s.onpointerleave = () => { line?.remove(); tip.hidden = true; };
  s.onclick = onPick ? e => onPick(at(e)) : null;
}

function drawLadder(n, played, best) {
  const s = $('ladder-svg'), w = s.clientWidth || 400, h = 150, tip = $('ladder').querySelector('.tip');
  chartFrame(s, w, h);
  const san = u => playLine(n.fen, [u])[0]?.san ?? u;
  const series = [];
  if (best) series.push([best, 'var(--best)', best === played ? `${san(best)} (played, best)` : `${san(best)} (best)`]);
  if (played && played !== best) series.push([played, 'var(--play)', `${san(played)} (played)`]);
  $('ladder').querySelector('.key').replaceChildren(...series.map(([, c, t]) => el('span', {}, el('i', { style: `background:${c}` }), t)));
  const val = (u, i) => n.ladder[i].moves[u] ?? 0;
  const top = Math.max(.1, Math.ceil(Math.max(...series.flatMap(([u]) => LADDER.map((_, i) => val(u, i)))) * 10) / 10);
  const x = i => 40 + i * (w - 56) / (LADDER.length - 1), y = v => 8 + (h - 32) * (1 - v / top);
  for (const v of [0, top / 2, top]) {
    s.append(svg('line', { x1: 40, x2: w - 8, y1: y(v), y2: y(v), stroke: 'var(--line)' }));
    const t = svg('text', { x: 34, y: y(v) + 4, 'text-anchor': 'end' });
    t.textContent = Math.round(v * 100) + '%';
    s.append(t);
  }
  LADDER.forEach((r, i) => {
    if (i % 2) return;
    const t = svg('text', { x: x(i), y: h - 4, 'text-anchor': 'middle' });
    t.textContent = r;
    s.append(t);
  });
  for (const [u, c] of series) {
    s.append(svg('polyline', { points: LADDER.map((_, i) => `${x(i)},${y(val(u, i))}`).join(' '), fill: 'none', stroke: c, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  }
  hover(s, tip, LADDER.length, x, i => `${LADDER[i]}: ` + series.map(([u]) => `${san(u)} ${Math.round(val(u, i) * 100)}%`).join(', '));
}

function drawGraph() {
  const s = $('graph-svg'), { main } = game, h = 110, w = s.clientWidth || 400;
  $('graph').hidden = main.length < 2;
  if (main.length < 2) return;
  chartFrame(s, w, h);
  const x = i => i * w / (main.length - 1), y = v => h - v * h / 100;
  s.append(svg('rect', { width: w, height: h, fill: '#33433f', rx: 4 }));
  const pts = main.map((n, i) => n.ev ? [x(i), y(winPct(n.ev.pvs[0]))] : null).filter(Boolean);
  if (pts.length > 1) s.append(svg('polygon', { points: `${pts[0][0]},${h} ${pts.map(p => p.join()).join(' ')} ${pts.at(-1)[0]},${h}`, fill: '#f0eee4' }));
  s.append(svg('line', { x1: 0, x2: w, y1: h / 2, y2: h / 2, stroke: '#8a9691', 'stroke-width': 1 }));
  const tone = { brilliant: '#12a594', great: '#3f7fd6', inaccuracy: '#e0a92a', mistake: '#e8642f', miss: '#e0558a', blunder: '#d3202c' };
  main.forEach((n, i) => {
    const v = verdict(n);
    if (tone[v?.label]) s.append(svg('circle', { cx: x(i), cy: y(winPct(n.ev.pvs[0])), r: 5, fill: tone[v.label], stroke: '#fff', 'stroke-width': 1.5 }));
  });
  const here = pathTo(cur).findLast(n => main.includes(n)), k = main.indexOf(here);
  s.append(svg('line', { x1: x(k), x2: x(k), y1: 0, y2: h, stroke: 'var(--play)', 'stroke-width': 2 }));
  hover(s, $('graph').querySelector('.tip'), main.length, x, i => {
    const n = main[i], v = verdict(n);
    return (i ? numbered(main[i - 1].fen, n.san) : 'Start') + (n.ev ? `  ${showScore(n.ev.pvs[0])}` : '') + (v ? `, ${LABELS[v.label][0].toLowerCase()}` : '');
  }, i => select(main[i]));
}

function drawSummary() {
  const host = $('summary'), { main } = game;
  if (main.length < 3 || main.some(n => !n.ev)) {
    host.replaceChildren(...(main.length < 3 ? [] : [el('div', { className: 'head' }, el('h2', {}, 'Summary')), el('p', { className: 'wait' }, 'Ready when every move has been reviewed.')]));
    return;
  }
  const count = { w: {}, b: {} };
  main.slice(1).forEach(n => {
    const c = count[n.parent.fen.split(' ')[1]], v = verdict(n).label;
    c[v] = (c[v] || 0) + 1;
  });
  const acc = accuracy(main);
  const row = (name, f, cls = '') => el('tr', { className: cls }, el('th', { scope: 'row' }, ...[name].flat()), el('td', {}, f('w')), el('td', {}, f('b')));
  host.replaceChildren(el('div', { className: 'head' }, el('h2', {}, 'Summary')),
    el('table', {}, el('tbody', {},
      el('tr', {}, el('th'), el('th', { scope: 'col' }, game.names.w), el('th', { scope: 'col' }, game.names.b)),
      row('Accuracy, Lichess formula', s => acc[s] == null ? 'n/a' : acc[s].toFixed(0) + '%', 'big'),
      ...Object.keys(LABELS).filter(l => l !== 'forced' || count.w[l] || count.b[l]).map(l => row([mark(l), ' ' + LABELS[l][0]], s => String(count[s][l] || 0))))), game.reviewed ? whoseGame() : '');
}

function drawPlayers() {
  const put = (host, s) => host.replaceChildren(
    el('div', {}, game.names[s], ' ', el('span', {}, game.elo[s] ? String(game.elo[s]) : '')),
    el('span', {}, [...pathTo(cur)].reverse().find(n => n.parent && n.parent.fen.split(' ')[1] === s)?.clock ?? ''));
  put($('top-player'), flipped ? 'w' : 'b');
  put($('bottom-player'), flipped ? 'b' : 'w');
}

function drawBar() {
  const s = cur.ev?.pvs[0], v = winPct(s), bar = $('bar');
  bar.classList.toggle('flip', flipped);
  bar.firstElementChild.style.height = v + '%';
  const b = bar.lastElementChild, low = (v >= 50) !== flipped;
  b.textContent = showScore(s);
  b.style.cssText = (low ? 'bottom:0;' : 'top:0;') + `color:${v >= 50 ? '#13211f' : '#f7f5ee'}`;
  bar.setAttribute('aria-label', 'Evaluation ' + showScore(s));
}

let sumSig = '';
function draw(full) {
  if (full) { drawBoard(); drawPlayers(); $('first').disabled = $('prev').disabled = !cur.parent; $('last').disabled = $('next').disabled = !cur.kids[0]; }
  // Rebuilding a list under the pointer would swallow clicks, so wait for the button to come up.
  if (pressed && !full) { stale = true; return; }
  drawArrow(); drawFx(); drawBar(); drawNote(); drawCoach(); drawLines(); drawHuman(); drawMoves(full); drawGraph(); drawSummary();
}
let pressed = false, stale = false;
addEventListener('pointerdown', () => { pressed = true; }, true);
for (const t of ['click', 'pointercancel', 'pointerup']) addEventListener(t, () => setTimeout(() => { pressed = false; if (stale) { stale = false; later(); } }, 60), true);
new ResizeObserver(() => later()).observe($('graph-svg'));

// ---------- the board under the pointer ----------

bindBoard($('board'), { fen: () => cur.fen, picked: () => picked, pick: s => { picked = s; drawBoard(); drawArrow(); }, play });

// ---------- Coach Rook ----------

const sans = (fen, pv, max) => playLine(fen, pv ?? [], max).map(m => m.san);

function drawCoach() {
  const n = cur, p = n.parent, v = verdict(n);
  if (!p) { coach.note('', '', null); return; }
  const label = numbered(p.fen, n.san), key = `${p.fen}|${n.uci}|${game.me ?? ''}`;
  if (!v || Math.min(n.ev.depth, p.ev.depth) < 14) { coach.note(key, label, null); return; }
  const best = p.ev.pvs[0]?.pv, now = n.ev.pvs[0];
  coach.note(key, label, {
    fen: p.fen, uci: n.uci, moveLabel: label, student: game.me, classification: v.label, loss: v.loss, sacrifice: n.sacrifice === true,
    evalBefore: showScore(p.ev.pvs[0]), evalAfter: showScore(now), mate: n.san.endsWith('#'),
    ...(best && best[0] !== n.uci ? { bestSan: sans(p.fen, best, 1)[0], bestLine: sans(p.fen, best, 6) } : {}),
    pvAfterUci: now?.pv?.slice(0, 6), pvAfterSan: sans(n.fen, now?.pv, 6),
    recent: pathTo(p).slice(-8).filter(x => x.parent).map(x => numbered(x.parent.fen, x.san)).join(' '),
  });
}

// What the coach needs to know to answer a question.
function coachContext(whole) {
  const p = cur.parent, v = verdict(cur), info = cur.live ?? cur.ev, { main } = game;
  const out = [`Game: ${game.names.w} (White) against ${game.names.b} (Black)${game.result ? `, result ${game.result}` : ''}.${game.me ? ` The student played ${sideName(game.me === 'w')}.` : ''}`];
  if (whole || main.length < 200) out.push('Moves with their marks: ' + main.slice(1).map(n => { const l = verdict(n)?.label; return numbered(n.parent.fen, n.san) + (l && (isError(l) || isMoveFx(l)) ? ` (${l}${isError(l) && n.parent.ev.pvs[0]?.pv ? `, best was ${sans(n.parent.fen, n.parent.ev.pvs[0].pv, 1)[0]}` : ''})` : ''); }).join(' '));
  out.push(`Position on the board (FEN): ${cur.fen}`);
  if (p) out.push(`Last move: ${numbered(p.fen, cur.san)}${v ? `, marked ${v.label}` : ''}.`);
  if (info) out.push(`Stockfish, depth ${info.depth}, White's view: ${info.pvs.map(l => `${showScore(l)} ${sans(cur.fen, l.pv, 8).join(' ')}`).join('; ')}`);
  return out.join('\n');
}

// ---------- controls ----------

const go = { first: () => game.root, prev: () => cur.parent, next: () => cur.kids[0], last: () => { let n = cur; while (n.kids[0]) n = n.kids[0]; return n; } };
for (const k in go) $(k).onclick = () => { const n = go[k](); if (n) select(n); };
$('flip').onclick = () => { flipped = !flipped; draw(true); };
$('next-error').onclick = () => {
  const { main } = game, here = main.indexOf(pathTo(cur).findLast(n => main.includes(n)));
  const errs = main.filter(n => { const v = verdict(n); return v && isError(v.label); });
  const n = errs.find(n => main.indexOf(n) > here) ?? errs[0];
  if (n) select(n);
  else say(main.some(n => !n.ev) ? 'Still reviewing. No mistakes found yet.' : 'No mistakes found in this game.');
};
addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey || $('review').hidden || document.body.dataset.view !== 'review') return;
  if (e.target.role === 'tab') return;
  const k = { ArrowLeft: 'prev', ArrowRight: 'next', Home: 'first', End: 'last', f: 'flip' }[e.key];
  if (!k) return;
  e.preventDefault();
  $(k).click();
});
$('pause').onclick = () => { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; think(); };
$('strength').onchange = () => { live?.quit(); live = null; game.main.forEach(n => { n.live = null; }); store.set('strength', $('strength').value); think(); };
$('speed').onchange = () => { store.set('search', $('speed').value); runPass(); };
$('reveal').onchange = () => { reveal = $('reveal').value; peeked = null; store.set('reveal', reveal); later(); };
const showMuted = () => { $('sound').textContent = isMuted() ? 'Sound off' : 'Sound on'; $('sound').setAttribute('aria-pressed', !isMuted()); };
$('sound').onclick = () => { setMuted(!isMuted()); showMuted(); if (!isMuted()) sounds.move(); };
showMuted();
$('rating').onchange = () => { if ($('rating').value !== 'own') store.set('rating', $('rating').value); runMaia(); askLadder(); later(); };

const TABS = ['chesscom', 'lichess', 'pgn', 'picture'];
function tab(name) {
  for (const t of TABS) { $('tab-' + t).setAttribute('aria-selected', t === name); $('tab-' + t).tabIndex = t === name ? 0 : -1; $('from-' + t).hidden = t !== name; }
  $('games').hidden = $('games').dataset.from !== name;
}
TABS.forEach((t, i) => {
  $('tab-' + t).onclick = () => tab(t);
  $('tab-' + t).onkeydown = e => {
    const d = { ArrowRight: 1, ArrowLeft: TABS.length - 1 }[e.key];
    if (d) { const n = TABS[(i + d) % TABS.length]; tab(n); $('tab-' + n).focus(); }
  };
});

// ---------- Chess.com ----------

const API = 'https://api.chess.com/pub/player/';
async function api(url) {
  let r;
  try { r = await fetch(url); } catch { throw Object.assign(new Error('Chess.com did not answer this page.'), { blocked: true }); }
  if (r.status === 404) throw new Error('Chess.com has no player with that username.');
  if (r.status === 429) throw new Error('Chess.com is asking us to slow down. Try again in a minute.');
  if (!r.ok) throw new Error(`Chess.com answered with an error (${r.status}).`);
  return r.json();
}

// Chess.com sometimes refuses requests made by other sites. Its own download link
// still works in a tab, and the file it saves can be opened here.
function sayFailed(err, user, month) {
  if (!err.blocked) { say(err.message); return; }
  const now = new Date();
  month ??= `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}`;
  say(err.message + ' Try again, or ', el('a', { href: `${API}${encodeURIComponent(user.toLowerCase())}/games/${month}/pgn`, target: '_blank', rel: 'noopener' }, `download the games of ${month.split('/').reverse().join('/')} from Chess.com`), ' and drop the file on this page.');
}

const gameRow = (res, white, against, speed, date, load) => {
  const b = el('button', {}, el('b', {}, res), el('span', {}, `${white ? 'White' : 'Black'} against ${against}`), el('span', {}, speed[0].toUpperCase() + speed.slice(1)),
    el('span', {}, new Date(date).toLocaleDateString('en', { day: 'numeric', month: 'short' })));
  b.onclick = () => load() && $('review').scrollIntoView();
  return el('li', {}, b);
};
const showGames = (from, ...kids) => { $('games').replaceChildren(...kids); $('games').dataset.from = from; $('games').hidden = false; };

let fetchRun = 0;
$('user-form').onsubmit = async e => {
  e.preventDefault();
  const user = $('username').value.trim(), run = ++fetchRun;
  if (!user) return;
  $('games').hidden = true;
  say('Getting your games from Chess.com…');
  try {
    const { archives = [] } = await api(`${API}${encodeURIComponent(user.toLowerCase())}/games/archives`);
    if (run !== fetchRun) return;
    store.set('username', user);
    if (!archives.length) { say(`${user} has no finished games on Chess.com.`); return; }
    const months = archives.map(u => /\/(\d{4})\/(\d{2})$/.exec(u)).filter(Boolean).reverse();
    const pick = el('select', { id: 'month' }, ...months.map(([, y, m]) => el('option', { value: `${y}/${m}` }, new Date(+y, m - 1).toLocaleDateString('en', { month: 'long', year: 'numeric' }))));
    const kind = el('select', { id: 'kind' }, ...[['', 'All speeds'], ['rapid', 'Rapid'], ['blitz', 'Blitz'], ['bullet', 'Bullet'], ['daily', 'Daily']].map(([v, t]) => el('option', { value: v }, t)));
    const list = el('ul');
    
    let games = [];
    const show = () => {
      const some = games.filter(g => !kind.value || g.time_class === kind.value);
      list.replaceChildren(...some.map(g => {
        const white = g.white.username.toLowerCase() === user.toLowerCase(), me = white ? g.white : g.black, you = white ? g.black : g.white;
        const res = me.result === 'win' ? 'Won' : you.result === 'win' ? 'Lost' : 'Drew';
        return gameRow(res, white, `${you.username} (${you.rating})`, g.time_class, g.end_time * 1000, () => tryLoad(g.pgn, user, 'chesscom'));
      }));
      say(some.length ? `${some.length} ${some.length === 1 ? 'game' : 'games'}. Pick one to review.` : 'No games match. Try another month or speed.');
    };
    const load = async () => {
      say('Getting your games from Chess.com…');
      const want = pick.value;
      try {
        const d = await api(`${API}${encodeURIComponent(user.toLowerCase())}/games/${want}`);
        if (want !== pick.value || run !== fetchRun) return;
        games = (d.games ?? []).filter(g => g.rules === 'chess' && g.pgn).reverse();
        show();
      } catch (err) { sayFailed(err, user, want); }
    };
    pick.onchange = load;
    kind.onchange = show;
    showGames('chesscom', el('div', { className: 'bar' }, el('label', { htmlFor: 'month' }, 'Month'), pick, el('label', { htmlFor: 'kind' }, 'Speed'), kind), list);
    await load();
  } catch (err) { if (run === fetchRun) sayFailed(err, user); }
};

// ---------- Lichess ----------

$('lichess-form').onsubmit = async e => {
  e.preventDefault();
  const user = $('lichess-name').value.trim(), run = ++fetchRun;
  if (!user) return;
  $('games').hidden = true;
  say('Getting your latest games from Lichess…');
  try {
    let r;
    try { r = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=50&pgnInJson=true&opening=true&clocks=true`, { headers: { Accept: 'application/x-ndjson' } }); }
    catch { throw new Error('Lichess did not answer. Check your connection and try again.'); }
    if (r.status === 404) throw new Error('Lichess has no player with that username.');
    if (r.status === 429) throw new Error('Lichess is asking us to slow down. Try again in a minute.');
    if (!r.ok) throw new Error(`Lichess answered with an error (${r.status}).`);
    const games = (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(g => g.variant === 'standard' && g.pgn);
    if (run !== fetchRun) return;
    store.set('lichess', user);
    if (!games.length) { say(`${user} has no standard games on Lichess yet.`); return; }
    showGames('lichess', el('ul', {}, ...games.map(g => {
      const { white, black } = g.players, mine = white.user?.name?.toLowerCase() === user.toLowerCase(), you = mine ? black : white;
      const res = !g.winner ? 'Drew' : (g.winner === 'white') === mine ? 'Won' : 'Lost';
      const against = you.user ? `${you.user.name} (${you.rating ?? '?'})` : you.aiLevel ? `Stockfish level ${you.aiLevel}` : 'an anonymous player';
      return gameRow(res, mine, against, g.speed, g.createdAt, () => tryLoad(g.pgn, user, 'lichess'));
    })));
    say(`Your latest ${games.length} ${games.length === 1 ? 'game' : 'games'}. Pick one to review.`);
  } catch (err) { if (run === fetchRun) say(err.message); }
};

// ---------- PGN and FEN ----------

function tryLoad(pgn, me, source) {
  try { loadPgn(pgn, me, source); say(''); return true; }
  catch (e) { say(`This game could not be read: ${e.message}`); return false; }
}

function openText(text) {
  text = text.trim();
  if (!text) { say('Paste a game first, or open a PGN file.'); return; }
  if (/^([pnbrqkPNBRQK1-8]+\/){7}[pnbrqkPNBRQK1-8]+( |$)/.test(text)) {
    const f = text.split(/\s+/);
    try { loadFen([f[0], f[1] ?? 'w', f[2] ?? '-', f[3] ?? '-', f[4] ?? 0, f[5] ?? 1].join(' ')); say(''); }
    catch (e) { say(`This FEN is not a legal position: ${e.message}`); }
    return;
  }
  const games = splitPgn(text);
  const mine = g => [store.get('username'), store.get('lichess')].find(u => u && [tag(g, 'White'), tag(g, 'Black')].some(n => n?.toLowerCase() === u.toLowerCase()));
  if (games.length === 1) { tryLoad(games[0], mine(games[0])); return; }
  const max = 500;
  tab('pgn');
  showGames('pgn', el('ul', {}, ...games.slice(0, max).map(g => {
    const b = el('button', {}, el('b', {}, (tag(g, 'Result') ?? '').replaceAll('1/2', '½')), el('span', {}, `${tag(g, 'White') ?? 'White'} against ${tag(g, 'Black') ?? 'Black'}`), el('span', {}, tag(g, 'Event') ?? ''), el('span', {}, tag(g, 'Date') ?? ''));
    b.onclick = () => tryLoad(g, mine(g)) && $('review').scrollIntoView();
    return el('li', {}, b);
  })));
  say(`This file has ${games.length} games.${games.length > max ? ` The first ${max} are listed.` : ''} Pick one to review.`);
}
$('pgn-form').onsubmit = e => { e.preventDefault(); openText($('pgn-text').value); };
$('pgn-file').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) openText(await f.text()); };

// ---------- pictures ----------

let pic = null; // { canvas, box, squares (as seen, from the top left), flip }
let brush = '';
async function openPicture(blob) {
  tab('picture');
  try { pic = { canvas: await toCanvas(blob) }; } catch { say('This file is not a picture the browser can open.'); return; }
  view('review');
  live?.stop();
  $('review').hidden = true;
  $('setup').hidden = false;
  const c = $('pic');
  c.width = pic.canvas.width;
  c.height = pic.canvas.height;
  c.getContext('2d').drawImage(pic.canvas, 0, 0);
  say('Looking for the board…');
  await new Promise(r => setTimeout(r, 30));
  pic.box = findBoard(pic.canvas.getContext('2d').getImageData(0, 0, c.width, c.height));
  placeBox();
  await readPicture(true);
}

function placeBox() {
  const k = $('pic').clientWidth / pic.canvas.width, b = pic.box;
  Object.assign($('box').style, { left: b.x * k + 'px', top: b.y * k + 'px', width: b.size * k + 'px', height: b.size * k + 'px' });
}
new ResizeObserver(() => pic?.box && placeBox()).observe($('pic'));

async function readPicture(first) {
  const p = pic;
  say('Reading the pieces…');
  try {
    const r = await readSquares(p.canvas, p.box);
    if (p !== pic) return;
    p.squares = r.squares;
    p.sure = r.sure;
    if (first) p.flip = r.flipped;
    say('');
    const doubts = r.sure.filter(v => v < .8).length;
    $('fix-note').textContent = !p.box.sure ? 'The board was hard to find. Drag the orange box so that it fits the board exactly.'
      : doubts ? `Check the ${doubts} outlined ${doubts === 1 ? 'square' : 'squares'}. Pick a piece below and tap a square to correct it.` : 'Compare it with your picture. Pick a piece below and tap a square to correct it.';
    drawEditor();
  } catch (e) { say(`The picture could not be read: ${e.message}`); }
}

function drawEditor() {
  if (!pic?.squares) return;
  const sq = pic.flip ? [...pic.squares].reverse() : pic.squares, sure = pic.flip ? [...pic.sure].reverse() : pic.sure;
  paintBoard($('edit-board'), sq, pic.flip);
  $('edit-board').querySelectorAll('div').forEach(d => {
    if (sure[d.dataset.i] < .8) d.classList.add('unsure');
    d.onclick = () => { const i = pic.flip ? 63 - d.dataset.i : +d.dataset.i; pic.squares[i] = brush; pic.sure[i] = 1; drawEditor(); };
  });
  $('turn-around').textContent = pic.flip ? 'Black is at the bottom' : 'White is at the bottom';
}
$('palette').append(...['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p', ''].map(p => {
  const names = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
  const b = el('button', { 'aria-pressed': p === '' }, p ? pieceImg(p) : 'Empty');
  if (p) b.setAttribute('aria-label', (p < 'a' ? 'White ' : 'Black ') + names[p.toLowerCase()]);
  b.onclick = () => { brush = p; $('palette').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); };
  return b;
}));
$('turn-around').onclick = () => { if (pic?.squares) { pic.flip = !pic.flip; drawEditor(); } };
$('cancel-position').onclick = () => { pic = null; $('setup').hidden = true; $('review').hidden = false; say(''); think(); later(); };
$('use-position').onclick = () => {
  if (!pic?.squares) return;
  const s = pic.flip ? [...pic.squares].reverse() : pic.squares;
  const rows = Array.from({ length: 8 }, (_, r) => s.slice(r * 8, r * 8 + 8).map(p => p || '1').join('').replace(/1+/g, m => m.length)).join('/');
  const at = (p, i) => s[i] === p;
  const castle = (at('K', 60) ? (at('R', 63) ? 'K' : '') + (at('R', 56) ? 'Q' : '') : '') + (at('k', 4) ? (at('r', 7) ? 'k' : '') + (at('r', 0) ? 'q' : '') : '');
  const flip = pic.flip;
  const turn = $('to-move').value, fen = `${rows} ${turn} ${castle || '-'} - 0 1`;
  try {
    loadFen(fen);
    flipped = flip;
    pic = null;
    draw(true);
    say('');
  } catch (e) { say(`This position is not legal yet: ${e.message}.`); }
};
{
  const box = $('box');
  let d = null;
  box.onpointerdown = e => { d = { x: e.clientX, y: e.clientY, b: { ...pic.box }, size: e.target !== box }; box.setPointerCapture(e.pointerId); };
  box.onpointermove = e => {
    if (!d) return;
    const k = pic.canvas.width / $('pic').clientWidth, dx = (e.clientX - d.x) * k, dy = (e.clientY - d.y) * k, { width: W, height: H } = pic.canvas;
    if (d.size) pic.box = { ...d.b, sure: true, size: Math.max(60, Math.min(W - d.b.x, H - d.b.y, d.b.size + (dx + dy) / 2)) };
    else pic.box = { ...d.b, sure: true, x: Math.max(0, Math.min(W - d.b.size, d.b.x + dx)), y: Math.max(0, Math.min(H - d.b.size, d.b.y + dy)) };
    placeBox();
  };
  box.onpointerup = () => { if (d) { d = null; readPicture(true); } };
}
$('pic-file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openPicture(f); };

function openFile(f) {
  if (f.type.startsWith('image/')) openPicture(f);
  else f.text().then(openText);
}
addEventListener('paste', e => { const f = [...(e.clipboardData?.files ?? [])].find(f => f.type.startsWith('image/')); if (f) { e.preventDefault(); openPicture(f); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) openFile(f); });

// ---------- pages ----------

const VIEWS = ['review', 'puzzles', 'progress'];
function view(name) {
  if (document.body.dataset.view === name) return;
  document.body.dataset.view = name;
  for (const v of VIEWS) $('go-' + v).setAttribute('aria-current', v === name ? 'page' : 'false');
  const hash = name === 'review' ? '' : '#' + name;
  if (location.hash !== hash) window.history.pushState(null, '', hash || location.pathname + location.search);
  if (name === 'puzzles') puzzles.open();
  if (name === 'progress') progress.open();
  if (name === 'review') { if (cur) { think(); later(); } }
  else { live?.stop(); toPlay = null; }
}
const fromHash = () => { const v = location.hash.slice(1); view(VIEWS.includes(v) ? v : 'review'); };
for (const v of VIEWS) $('go-' + v).onclick = e => { e.preventDefault(); view(v); };
addEventListener('popstate', fromHash);

puzzles.setup((fen, black) => { loadFen(fen); flipped = black; draw(true); });
progress.setup({
  openFen: fen => { loadFen(fen); scrollTo(0, 0); },
  openPgn: g => { if (tryLoad(g.pgn, g.color === 'w' ? g.white : g.black)) { game.saved = 'This game is already in My progress.'; scrollTo(0, 0); } },
  findGames: (source, name) => { view('review'); tab(source); $(source === 'lichess' ? 'lichess-name' : 'username').value = name; $(source === 'lichess' ? 'lichess-form' : 'user-form').requestSubmit(); },
});
coach.setup(coachContext, later);

// ---------- start ----------

$('username').value = store.get('username') ?? '';
$('lichess-name').value = store.get('lichess') ?? '';
$('speed').value = store.get('search') ?? 'd18';
$('strength').value = store.get('strength') ?? 'lite';
$('reveal').value = reveal = store.get('reveal') === 'before' ? 'before' : 'after';
tab('chesscom');
const first = location.hash.slice(1);
loadPgn(EXAMPLE);
game.example = true;
say('This is an example game, played in Paris in 1858. Load one of yours to replace it.');
if (VIEWS.includes(first)) view(first);
