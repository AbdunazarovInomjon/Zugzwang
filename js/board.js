// Drawing a board and moving pieces on it with a mouse, a finger or two taps.
import { Chess } from '../vendor/chess.js';

export const el = (name, props = {}, ...kids) => {
  const e = document.createElement(name);
  for (const [k, v] of Object.entries(props)) k in e ? (e[k] = v) : e.setAttribute(k, v);
  e.append(...kids.filter(k => k != null && k !== ''));
  return e;
};
export const pieceImg = p => el('img', { src: `pieces/${p === p.toUpperCase() ? 'w' : 'b'}${p.toUpperCase()}.svg`, alt: '', draggable: false });
export const squareName = i => 'abcdefgh'[i & 7] + (8 - (i >> 3));
export const squareIndex = s => (8 - s[1]) * 8 + s.charCodeAt(0) - 97;
export const cellOf = (host, s) => host.querySelector(`[data-i="${squareIndex(s)}"]`);

export function paintBoard(host, squares, flip) {
  host.replaceChildren(...Array.from({ length: 64 }, (_, v) => {
    const i = flip ? 63 - v : v, r = i >> 3, c = i & 7;
    const d = el('div', { className: (r + c) % 2 ? 'd' : '' });
    d.dataset.i = i;
    if (squares[i]) d.append(el('span', { className: 'piece' }, pieceImg(squares[i])));
    if ((v >> 3) === 7) d.append(el('small', { className: 'f' }, 'abcdefgh'[c]));
    if ((v & 7) === 0) d.append(el('small', { className: 'r' }, String(8 - r)));
    return d;
  }));
}

export function fenSquares(fen) {
  const out = [];
  for (const c of fen.split(' ')[0]) if (c !== '/') +c ? out.push(...Array(+c).fill('')) : out.push(c);
  return out;
}

// Marks the last move, and the picked piece with the squares it can go to.
export function highlight(host, fen, uci, picked) {
  if (uci) {
    cellOf(host, uci.slice(0, 2)).classList.add('from');
    cellOf(host, uci.slice(2, 4)).classList.add('to');
  }
  if (picked) {
    cellOf(host, picked).classList.add('sel');
    for (const m of new Chess(fen).moves({ square: picked, verbose: true })) cellOf(host, m.to).classList.add('dot', m.captured ? 'cap' : 'x');
  }
}

// at: { fen(), picked(), pick(square or null) which also redraws, play(uci), locked?() }
export function bindBoard(b, at) {
  let drag = null;
  const under = e => { const c = document.elementsFromPoint(e.clientX, e.clientY).find(x => x.dataset?.i && x.parentNode === b); return c && squareName(+c.dataset.i); };
  const tryMove = (from, to) => {
    const ms = new Chess(at.fen()).moves({ square: from, verbose: true }).filter(m => m.to === to);
    if (!ms.length) return false;
    if (ms.length === 1) { at.play(from + to); return true; }
    const white = at.fen().split(' ')[1] === 'w';
    const box = el('div', { className: 'promo' }, ...['q', 'n', 'r', 'b'].map(p => {
      const x = el('button', { 'aria-label': 'Promote to ' + { q: 'queen', n: 'knight', r: 'rook', b: 'bishop' }[p] }, pieceImg(white ? p.toUpperCase() : p));
      x.onclick = e => { e.stopPropagation(); at.play(from + to + p); };
      return x;
    }));
    box.onpointerdown = e => e.stopPropagation();
    b.append(box);
    return true;
  };
  b.onpointerdown = e => {
    if (e.button || at.locked?.()) return;
    const s = under(e), picked = at.picked();
    if (!s) return;
    if (picked && picked !== s && tryMove(picked, s)) return;
    const p = fenSquares(at.fen())[squareIndex(s)], white = at.fen().split(' ')[1] === 'w';
    const mine = p && (p === p.toUpperCase()) === white;
    at.pick(mine ? s : null);
    if (mine) { drag = { s, x: e.clientX, y: e.clientY, img: cellOf(b, s).querySelector('img'), again: picked === s }; b.setPointerCapture(e.pointerId); }
  };
  b.onpointermove = e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.on && Math.hypot(dx, dy) < 5) return;
    drag.on = true;
    drag.img.classList.add('drag');
    drag.img.parentNode.style.zIndex = 5;
    drag.img.style.transform = `translate(${dx}px,${dy}px) scale(1.12)`;
  };
  b.onpointerup = e => {
    if (!drag) return;
    const d = drag, s = under(e);
    drag = null;
    if (d.on) { if (s && s !== d.s && tryMove(d.s, s)) return; at.pick(null); }
    else at.pick(d.again ? null : at.picked());
  };
  b.onpointercancel = () => { drag = null; at.pick(null); };
}
