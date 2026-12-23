// Runs the two neural networks off the main thread:
//  - Maia-3, which predicts what a human of a given rating would play
//  - a small classifier that names the piece on each square of a board picture
import * as ort from '../vendor/ort.wasm.bundle.min.mjs';
import { Chess } from '../vendor/chess.js';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: new URL('../vendor/ort-wasm-simd-threaded.wasm', import.meta.url).href };

const sessions = {};

async function download(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const parts = [];
  let got = 0;
  for (const r = res.body.getReader(); ;) {
    const { done, value } = await r.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress?.(got, total);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

function session(name, file) {
  sessions[name] ??= download(new URL(`../models/${file}`, import.meta.url), (got, total) => postMessage({ progress: name, got, total }))
    .then(bytes => ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }))
    .catch(e => { delete sessions[name]; throw e; });
  return sessions[name];
}

const CHANNEL = { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 };

// One board as 64 squares x 12 piece channels, seen from the side to move.
function tokens(fen) {
  const [placement, turn] = fen.split(' ');
  const out = new Float32Array(768);
  placement.split('/').forEach((row, r) => {
    let file = 0;
    for (const c of row) {
      if (c >= '1' && c <= '8') { file += +c; continue; }
      const white = c === c.toUpperCase();
      const rank = turn === 'w' ? 7 - r : r;
      const own = white === (turn === 'w');
      out[(rank * 8 + file) * 12 + CHANNEL[c.toLowerCase()] + (own ? 0 : 6)] = 1;
      file++;
    }
  });
  return out;
}

const sq = s => (s.charCodeAt(1) - 49) * 8 + s.charCodeAt(0) - 97;
const flip = s => s[0] + (9 - s[1]);

function moveIndex(from, to, promo, black) {
  if (black) { from = flip(from); to = flip(to); }
  if (promo) return 4096 + 32 * (from.charCodeAt(0) - 97) + 4 * (to.charCodeAt(0) - 97) + 'qrbn'.indexOf(promo);
  return sq(from) * 64 + sq(to);
}

// items: [{ fens: [oldest … current], self, oppo }]
async function maia(items) {
  const net = await session('maia', 'maia3_5m.onnx');
  const n = items.length;
  const x = new Float32Array(n * 6144);
  items.forEach(({ fens }, b) => {
    const boards = fens.slice(-8).map(tokens);
    while (boards.length < 8) boards.unshift(boards[0]);
    for (let s = 0; s < 64; s++)
      for (let h = 0; h < 8; h++)
        x.set(boards[h].subarray(s * 12, s * 12 + 12), b * 6144 + s * 96 + h * 12);
  });
  const elo = k => new ort.Tensor('int64', BigInt64Array.from(items, i => BigInt(Math.round(i[k]))), [n]);
  const out = await net.run({ tokens: new ort.Tensor('float32', x, [n, 64, 96]), self_elo: elo('self'), oppo_elo: elo('oppo') });
  const logits = out.logits_move.data, value = out.logits_value.data;
  return items.map(({ fens }, b) => {
    const chess = new Chess(fens.at(-1));
    const black = chess.turn() === 'b';
    const legal = chess.moves({ verbose: true }).map(m => ({ uci: m.from + m.to + (m.promotion ?? ''), z: logits[b * 4352 + moveIndex(m.from, m.to, m.promotion, black)] }));
    const top = Math.max(...legal.map(m => m.z));
    const sum = legal.reduce((s, m) => s + (m.p = Math.exp(m.z - top)), 0);
    const w = [0, 1, 2].map(i => Math.exp(value[b * 3 + i]));
    return {
      moves: Object.fromEntries(legal.map(m => [m.uci, m.p / sum]).sort((a, b) => b[1] - a[1])),
      win: (w[2] + w[1] / 2) / (w[0] + w[1] + w[2]),
    };
  });
}

// 64 RGB tiles of 32x32, planar, 0..1 → 64 rows of 13 class probabilities
async function tiles(data) {
  const net = await session('board', 'board.onnx');
  const out = await net.run({ x: new ort.Tensor('float32', data, [data.length / 3072, 3, 32, 32]) });
  return out.p.data;
}

let queue = Promise.resolve();
onmessage = ({ data: { id, type, arg } }) => {
  queue = queue.then(async () => {
    try { postMessage({ id, result: await (type === 'maia' ? maia(arg) : tiles(arg)) }); }
    catch (e) { postMessage({ id, error: String(e?.message ?? e) }); }
  });
};
