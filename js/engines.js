// Stockfish over UCI, and the client side of nn-worker.js.

const FILES = { lite: 'stockfish-19-lite-single.js', full: 'stockfish-19-single.js' };

export class Stockfish {
  constructor(kind = 'lite', hash = 32) {
    this.worker = new Worker(new URL(`../vendor/${FILES[kind]}`, import.meta.url));
    this.ready = new Promise((ok, fail) => {
      this.worker.onerror = e => { // a crash also ends the search that caused it
        e.preventDefault();
        this.dead = true;
        fail(new Error(e.message || 'Stockfish failed to start'));
        this.job?.ok(null);
        this.job = null;
      };
      this.worker.onmessage = ({ data }) => {
        if (typeof data !== 'string') return;
        if (data === 'uciok') { this.send(`setoption name Hash value ${hash}`); this.send('isready'); }
        else if (data === 'readyok') ok();
        else this.line(data);
      };
    });
    this.ready.catch(() => {});
    this.chain = Promise.resolve();
    this.send('uci');
  }

  send(s) { this.worker.postMessage(s); }

  // Runs one search at a time. Scores come back from White's side.
  // limit is a UCI limit such as "movetime 500" or "depth 24".
  go(fen, limit, { lines = 1, onInfo, cancelled } = {}) {
    const run = async () => {
      await this.ready;
      if (cancelled?.()) return null;
      return new Promise(ok => {
        this.job = { white: fen.split(' ')[1] === 'w', pvs: [], depth: 0, onInfo, ok };
        this.send(`setoption name MultiPV value ${lines}`);
        this.send(`position fen ${fen}`);
        this.send(`go ${limit}`);
      });
    };
    return (this.chain = this.chain.then(run, run));
  }

  stop() { this.send('stop'); }
  quit() { this.worker.terminate(); }

  line(s) {
    const job = this.job;
    if (!job) return;
    if (s.startsWith('bestmove')) {
      this.job = null;
      job.ok({ depth: job.depth, pvs: job.pvs.filter(Boolean) });
      return;
    }
    const m = /^info depth (\d+).*? multipv (\d+) score (cp|mate) (-?\d+)( \w+bound)?.*? pv (.+)$/.exec(s);
    if (!m || m[5]) return;
    const v = +m[4] * (job.white ? 1 : -1);
    job.depth = +m[1];
    job.pvs[m[2] - 1] = { [m[3]]: v, pv: m[6].trim().split(' '), depth: +m[1] };
    job.onInfo?.({ depth: job.depth, pvs: job.pvs.filter(Boolean) });
  }
}

let nn, seq = 0;
const waiting = new Map();
export const onDownload = new Set();

export function ask(type, arg) {
  if (!nn) {
    nn = new Worker(new URL('./nn-worker.js', import.meta.url), { type: 'module' });
    nn.onmessage = ({ data }) => {
      if (data.progress) { onDownload.forEach(f => f(data)); return; }
      const w = waiting.get(data.id);
      waiting.delete(data.id);
      data.error ? w.fail(new Error(data.error)) : w.ok(data.result);
    };
    nn.onerror = e => {
      waiting.forEach(w => w.fail(new Error(e.message || 'The neural network worker failed to start')));
      waiting.clear();
      nn = null;
    };
  }
  return new Promise((ok, fail) => {
    waiting.set(++seq, { ok, fail });
    nn.postMessage({ id: seq, type, arg });
  });
}
