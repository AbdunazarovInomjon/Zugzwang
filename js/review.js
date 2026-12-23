// Pure functions: scores, move labels, accuracy and the plain-English notes.
import { Chess } from '../vendor/chess.js';

// Win chance for White, 0..100, from a White-side score (Lichess's published curve).
export function winPct(s) {
  if (!s) return 50;
  if (s.mate !== undefined) return s.mate > 0 ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, s.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function showScore(s) {
  if (!s) return '';
  if (s.over) return s.over;
  if (s.mate !== undefined) return (s.mate < 0 ? '−' : '') + 'M' + Math.abs(s.mate);
  const v = s.cp / 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(Math.abs(v) >= 10 ? 1 : 2);
}

// name, mark, sentence for the note
export const LABELS = {
  brilliant: ['Brilliant', '!!'], great: ['Great', '!'], best: ['Best', '★'], excellent: ['Excellent', '✓✓'], good: ['Good', '✓'],
  book: ['Book', 'B'], forced: ['Only move', '→'],
  inaccuracy: ['Inaccuracy', '?!'], mistake: ['Mistake', '?'], miss: ['Miss', '✕'], blunder: ['Blunder', '??'],
};
export const isError = l => l === 'inaccuracy' || l === 'mistake' || l === 'miss' || l === 'blunder';

// before / after: evaluations { pvs:[{cp|mate,pv}] }; loss is in win-chance points for the mover.
// facts: { legal, check, book, sacrifice, recapture, slip } about the move:
//   legal      number of legal moves there were
//   check      the mover was in check
//   book       the move is known opening theory
//   sacrifice  a function that says whether the move gives up material
//   recapture  it takes back on the square where the opponent just captured
//   slip       the opponent's last move was a mistake or a blunder
export function judge(before, after, uci, white, facts) {
  const own = s => (white ? winPct(s) : 100 - winPct(s));
  const was = own(before.pvs[0]), now = own(after.pvs[0]);
  const isBest = before.pvs[0]?.pv?.[0] === uci;
  const loss = isBest ? 0 : Math.max(0, was - now);
  const as = label => ({ loss, label });
  if (facts.legal === 1) return as('forced');
  if (facts.book && loss < 10) return as('book');
  if (loss < 2) {
    const other = before.pvs.find(l => l.pv?.[0] !== uci);
    // Brilliant: a sound sacrifice, in a game that was not already won without it.
    if (now >= 50 && other && own(other) < 97 && facts.sacrifice?.()) return as('brilliant');
    // Great: the only move that keeps the result, unless it only takes a piece back or answers a check.
    if (isBest && other && was - own(other) >= 10 && !facts.recapture && !facts.check && !after.pvs[0].over) return as('great');
    return as(isBest ? 'best' : 'excellent');
  }
  if (loss < 5) return as('good');
  if (loss < 10) return as('inaccuracy');
  // Miss: the opponent slipped, and the chance was let go without ending up worse.
  if (facts.slip && now >= 45) return as('miss');
  return as(loss < 15 ? 'mistake' : 'blunder');
}

export const moveAccuracy = loss => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669 + 1));

// Lichess's game accuracy: mean of a volatility-weighted mean and a harmonic mean.
// wins[i] is White's win chance after ply i (wins[0] is the start position).
export function gameAccuracy(wins, whiteFirst = true) {
  const n = wins.length - 1;
  const res = { w: null, b: null };
  if (n < 2) return res;
  const size = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const sd = a => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };
  const weight = i => {
    const start = Math.max(0, i + 2 - size);
    return Math.max(0.5, Math.min(12, sd(wins.slice(start, start + size))));
  };
  for (const side of ['w', 'b']) {
    let sw = 0, s = 0, inv = 0, k = 0;
    for (let i = 0; i < n; i++) {
      const white = (i % 2 === 0) === whiteFirst;
      if (white !== (side === 'w')) continue;
      const acc = moveAccuracy(Math.max(0, white ? wins[i] - wins[i + 1] : wins[i + 1] - wins[i]));
      const w = weight(i);
      sw += w; s += w * acc; inv += 1 / Math.max(acc, 1); k++;
    }
    if (k) res[side] = (s / sw + k / inv) / 2;
  }
  return res;
}

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export function material(fen) {
  let v = 0;
  for (const c of fen.split(' ')[0]) {
    const x = VALUE[c.toLowerCase()];
    if (x) v += c === c.toUpperCase() ? x : -x;
  }
  return v;
}

// Material the side to move can win by captures on one square, cheapest piece first.
function exchange(chess, square) {
  const take = chess.moves({ verbose: true }).filter(m => m.to === square && m.captured)
    .sort((a, b) => (VALUE[a.piece] || 99) - (VALUE[b.piece] || 99))[0];
  if (!take) return 0;
  chess.move(take);
  const won = VALUE[take.captured] - exchange(chess, square);
  chess.undo();
  return Math.max(0, won);
}

// Does the move leave a piece to be taken, for at least a point more than it took?
export function isSacrifice(before, uci) {
  const chess = new Chess(before);
  const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  if (m.promotion || chess.isCheckmate()) return false;
  const targets = new Set(chess.moves({ verbose: true }).filter(x => x.captured && VALUE[x.captured] >= 3).map(x => x.to));
  let hangs = 0;
  for (const t of targets) hangs = Math.max(hangs, exchange(chess, t));
  return hangs - (m.captured ? VALUE[m.captured] : 0) >= 1;
}

// Plays a UCI line and returns its moves with positions.
export function playLine(fen, ucis, max = 12) {
  const chess = new Chess(fen), out = [];
  for (const u of ucis.slice(0, max)) {
    try {
      const m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      out.push({ san: m.san, uci: u, fen: chess.fen(), capture: !!m.captured || !!m.promotion });
    } catch { break; }
  }
  return out;
}

// Material White gains along a line, read at the last quiet point of its first ten plies.
export function lineGain(fen, ucis) {
  const line = playLine(fen, ucis, 11);
  let end = null;
  for (let i = 0; i < line.length && i < 10; i++)
    if (!line[i].capture && !(line[i + 1]?.capture)) end = line[i];
  return end ? material(end.fen) - material(fen) : 0;
}

const amount = v => v >= 3 ? `about ${v} points of material` : v === 2 ? 'two pawns’ worth of material' : 'a pawn';
export const sideName = w => (w ? 'White' : 'Black');
export const numbered = (fen, san) => { const p = fen.split(' '); return p[5] + (p[1] === 'w' ? '. ' : '… ') + san; };

// Sentences on one played move. node/parent carry fen, san, ev, verdict.
export function explain(parent, node) {
  const white = parent.fen.split(' ')[1] === 'w', sign = white ? 1 : -1;
  const best = parent.ev.pvs[0], now = node.ev.pvs[0];
  const out = [];
  if (now?.over) {
    out.push(now.over === '½' ? 'The game is drawn here.' : 'Checkmate.');
    return out;
  }
  if (!best || !now) return out;
  const { label, loss } = node.verdict;
  const bestLine = playLine(parent.fen, best.pv);
  if (!isError(label)) {
    const alt = parent.ev.pvs.find(l => l.pv?.[0] !== node.uci);
    if (label === 'brilliant') out.push('A sacrifice that works: it gives up material and still keeps the advantage.');
    else if (label === 'great') out.push(`The only good move here. The next best choice leads to ${showScore(alt)} instead of ${showScore(now)}.`);
    else if (label === 'book') out.push('A known opening move.');
    else if (label === 'best') out.push('This is Stockfish’s first choice.');
    else if (label === 'forced') out.push('This was the only legal move.');
    else if (bestLine[0]) out.push(`Fine. Stockfish slightly prefers ${bestLine[0].san}.`);
    return out;
  }
  const reply = playLine(node.fen, now.pv);
  if (label === 'miss') out.push(`${sideName(!white)} had just slipped, and this lets the chance go.`);
  out.push(`${sideName(white)}’s winning chances fall by ${Math.round(loss)} points, from ${showScore(best)} to ${showScore(now)}.`);
  const theirMate = now.mate !== undefined && now.mate * sign < 0;
  const hadMate = best.mate !== undefined && best.mate * sign > 0;
  if (hadMate) out.push(`There was a forced mate in ${Math.abs(best.mate)}, starting with ${bestLine[0].san}.`);
  if (theirMate && reply[0]) out.push(`${sideName(!white)} now has a forced mate in ${Math.abs(now.mate)}, starting with ${reply[0].san}.`);
  else if (reply[0]) {
    const lost = -sign * lineGain(node.fen, now.pv);
    out.push(lost >= 1 ? `After ${reply[0].san}, ${sideName(!white)} wins ${amount(lost)}.` : `The strongest reply is ${reply[0].san}.`);
  }
  if (!hadMate && bestLine[0]) {
    const gain = sign * lineGain(parent.fen, best.pv);
    out.push(gain >= 1 ? `${bestLine[0].san} would have won ${amount(gain)}.` : `${bestLine[0].san} was better.`);
  }
  return out;
}

// What Maia adds: was this a normal slip for the rating, and was the best move findable?
export function humanNote(p, pBest, rating) {
  const pc = v => (v < 0.01 ? 'under 1%' : Math.round(v * 100) + '%');
  let s = `Maia expects ${pc(p)} of ${rating}-rated players to play this and ${pc(pBest)} to find the best move.`;
  if (pBest >= 0.3) s += ' You could be expected to find it, so this one is worth reviewing first.';
  else if (p >= 0.25) s += ' It is a typical slip at this level, so learning the pattern will pay off often.';
  else if (pBest < 0.08) s += ' The best move is hard to see at this level.';
  return s;
}

// Splits a file that may hold many games.
export function splitPgn(text) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  const parts = text.split(/\n\s*\n(?=\[\w+\s+")/);
  return parts.map(s => s.trim()).filter(Boolean);
}
export const tag = (pgn, name) => new RegExp(`^\\[${name}\\s+"([^"]*)"\\]`, 'm').exec(pgn)?.[1];

// Stockfish stops on positions that cannot arise in chess, so name the problem first.
export function setupProblem(fen) {
  const c = new Chess(fen), [placement, turn] = fen.split(' ');
  for (const white of [true, false]) {
    const men = [...placement].filter(p => /[a-z]/i.test(p) && (p === p.toUpperCase()) === white).map(p => p.toLowerCase());
    const n = p => men.filter(m => m === p).length;
    const extra = Math.max(0, n('q') - 1) + Math.max(0, n('r') - 2) + Math.max(0, n('b') - 2) + Math.max(0, n('n') - 2);
    if (n('p') > 8) return `${sideName(white)} has more than 8 pawns`;
    if (extra > 8 - n('p')) return `${sideName(white)} has too many pieces`;
  }
  const king = c.findPiece({ type: 'k', color: turn === 'w' ? 'b' : 'w' })[0];
  if (c.isAttacked(king, turn)) return `${sideName(turn === 'b')} is in check, so it must be ${sideName(turn === 'b')}’s move`;
  return '';
}
