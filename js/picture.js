// Turns a picture of a board into a position.
import { ask } from './engines.js';

const CLASSES = ['', 'P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k'];

export async function toCanvas(blob, max = 1000) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

// Finds the 8x8 grid. Straight edges repeat at an even spacing in both
// directions; the best candidates are then checked for the light/dark pattern.
export function findBoard(img) {
  const { width: W, height: H, data } = img;
  const px = (x, y, c) => data[(y * W + x) * 4 + c];
  const col = new Float32Array(W + 1), row = new Float32Array(H + 1);
  for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) {
    const d = Math.abs(px(x, y, 0) - px(x - 1, y, 0)) + Math.abs(px(x, y, 1) - px(x - 1, y, 1)) + Math.abs(px(x, y, 2) - px(x - 1, y, 2));
    col[x] += Math.min(d, 120);
  }
  for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) {
    const d = Math.abs(px(x, y, 0) - px(x, y - 1, 0)) + Math.abs(px(x, y, 1) - px(x, y - 1, 1)) + Math.abs(px(x, y, 2) - px(x, y - 1, 2));
    row[y] += Math.min(d, 120);
  }
  // subtract the local average so that busy areas do not look like edges
  const sharpen = a => a.map((v, i) => {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - 6); j <= Math.min(a.length - 1, i + 6); j++) { s += a[j]; n++; }
    return Math.max(0, v - s / n);
  });
  const cs = sharpen(col), rs = sharpen(row);
  const at = (a, p) => { const i = Math.round(p); return Math.max(a[i] || 0, (a[i - 1] || 0), (a[i + 1] || 0)); };
  const comb = (a, len, s) => {
    const best = [];
    for (let o = 0; o + 8 * s <= len + 1.5; o++) {
      const v = [];
      for (let k = 1; k < 8; k++) v.push(at(a, o + k * s));
      v.sort((p, q) => p - q);
      best.push([v[0] + v[1] + v[2] + v[3] + (v[4] + v[5] + v[6]) * .3, o]);
    }
    best.sort((p, q) => q[0] - p[0]);
    const keep = [];
    for (const b of best) if (keep.every(k => Math.abs(k[1] - b[1]) > 2)) { keep.push(b); if (keep.length === 4) break; }
    return keep;
  };
  const cand = [];
  const side = Math.min(W, H);
  for (let s = Math.max(12, side / 40); s <= side / 8 + .2; s += Math.max(.125, s / 500)) {
    const xs = comb(cs, W, s), ys = comb(rs, H, s);
    for (const [a, x] of xs) for (const [b, y] of ys) cand.push([Math.min(a / H, b / W) * Math.sqrt(s), x, y, s]);
  }
  cand.sort((a, b) => b[0] - a[0]);
  // light/dark check, sampled near the corners of each square where pieces rarely reach
  const checker = (x0, y0, s) => {
    let sum = [0, 0, 0], e = [];
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const v = [];
      for (const [u, w] of [[.12, .12], [.88, .12], [.12, .88], [.88, .88], [.5, .08], [.08, .5], [.92, .5]]) {
        const x = Math.min(W - 1, Math.max(0, Math.round(x0 + (c + u) * s))), y = Math.min(H - 1, Math.max(0, Math.round(y0 + (r + w) * s)));
        v.push(px(x, y, 0) * .3 + px(x, y, 1) * .59 + px(x, y, 2) * .11);
      }
      v.sort((a, b) => a - b);
      e.push([(r + c) % 2, v[3]]);
    }
    const g = [0, 1].map(p => e.filter(q => q[0] === p).map(q => q[1]).sort((a, b) => a - b));
    const med = g.map(a => a[16]);
    const spread = g.map((a, i) => a.reduce((t, v) => t + Math.min(60, Math.abs(v - med[i])), 0) / 32);
    return { ok: med[0] > med[1], contrast: Math.abs(med[0] - med[1]) / (6 + spread[0] + spread[1]) };
  };
  let best = null;
  const top = cand[0]?.[0] || 1;
  for (const [v, x, y, s] of cand.slice(0, 1500)) {
    const k = checker(x, y, s);
    const score = (v / top) * .6 + Math.min(k.contrast, 6) / 6 + (k.ok ? .15 : 0);
    if (!best || score > best.score) best = { score, x, y, size: s * 8, contrast: k.contrast };
  }
  if (!best) return { x: 0, y: 0, size: side, sure: false };
  return { x: best.x, y: best.y, size: best.size, sure: best.contrast > 1.2 };
}

// Reads the 64 squares inside box. Returns pieces from the top left, row by row.
export async function readSquares(canvas, box) {
  const n = 32, c = document.createElement('canvas');
  c.width = c.height = n * 8;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#888';
  g.fillRect(0, 0, c.width, c.height);
  // halve in steps so that thin outlines survive the shrink
  let src = canvas, b = { ...box };
  while (b.size > n * 16) {
    const h = document.createElement('canvas');
    h.width = Math.ceil(src.width / 2); h.height = Math.ceil(src.height / 2);
    const k = h.getContext('2d');
    k.imageSmoothingQuality = 'high';
    k.drawImage(src, 0, 0, src.width / 2, src.height / 2);
    src = h;
    b = { x: b.x / 2, y: b.y / 2, size: b.size / 2 };
  }
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, b.x, b.y, b.size, b.size, 0, 0, n * 8, n * 8);
  const d = g.getImageData(0, 0, n * 8, n * 8).data;
  const x = new Float32Array(64 * 3 * n * n);
  for (let t = 0; t < 64; t++) for (let ch = 0; ch < 3; ch++) for (let i = 0; i < n * n; i++) {
    const px = (t & 7) * n + (i % n), py = (t >> 3) * n + Math.floor(i / n);
    x[t * 3 * n * n + ch * n * n + i] = d[(py * n * 8 + px) * 4 + ch] / 255;
  }
  const p = await ask('tiles', x);
  const squares = [], sure = [];
  for (let t = 0; t < 64; t++) {
    let k = 0;
    for (let j = 1; j < 13; j++) if (p[t * 13 + j] > p[t * 13 + k]) k = j;
    squares.push(CLASSES[k]);
    sure.push(p[t * 13 + k]);
  }
  return { squares, sure, flipped: looksFlipped(squares) };
}

// Black at the bottom? White pawns and king sit nearer the bottom otherwise.
export function looksFlipped(squares) {
  let v = 0;
  squares.forEach((p, i) => {
    if (!p) return;
    const w = /[pk]/i.test(p) ? 2 : 1, r = (i >> 3) - 3.5;
    v += p === p.toUpperCase() ? r * w : -r * w;
  });
  return v < 0;
}
