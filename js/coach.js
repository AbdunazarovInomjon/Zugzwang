// Coach Rook: a short note on each move, and answers to questions. Needs the server and an AI key there.
import { el } from './board.js';
import { online, stream } from './server.js';

const $ = id => document.getElementById(id);
const read = k => { try { return localStorage.getItem('review.' + k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem('review.' + k, v); } catch { /* private mode */ } };

let cache;
try { cache = new Map(JSON.parse(read('coach-notes') ?? '[]')); } catch { cache = new Map(); }
function remember(key, text) {
  cache.set(key, text);
  while (cache.size > 400) cache.delete(cache.keys().next().value);
  write('coach-notes', JSON.stringify([...cache]));
}

// Headings, bold and lists, built from text nodes so that nothing in the answer can run.
export function rich(text) {
  const bold = s => s.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map(t => (/^\*\*.+\*\*$/.test(t) ? el('b', {}, t.slice(2, -2)) : t));
  const out = [];
  let list = null;
  for (const line of text.split('\n')) {
    const item = /^\s*(?:[-*•]|\d+\.)\s+(.*)/.exec(line), head = /^#{1,4}\s+(.*)/.exec(line);
    if (item) { if (!list) out.push(list = el('ul')); list.append(el('li', {}, ...bold(item[1]))); continue; }
    if (!line.trim()) continue;
    list = null;
    out.push(head ? el('h3', {}, head[1].replaceAll('**', '')) : el('p', {}, ...bold(line)));
  }
  return out;
}

let ready = false, auto = read('coach-auto') !== '0', shown = null, wanted = null, ctrl, timer;

// key names the move; request is null while Stockfish is still looking at it.
export function note(key, label, request) {
  if (!ready) return;
  const id = key + (request ? '|' + request.classification : '');
  if (id === shown) return;
  shown = id;
  clearTimeout(timer);
  ctrl?.abort();
  const body = $('coach-note');
  const say = t => body.replaceChildren(el('p', { className: 'wait' }, t));
  $('coach-move').textContent = label;
  if (!key) { say('Go to a move, or play one on the board, and I will explain it here.'); return; }
  if (!request) { say('Waiting for Stockfish to look at this move…'); return; }
  if (cache.has(id)) { body.replaceChildren(...rich(cache.get(id))); return; }
  const get = async () => {
    const mine = ctrl = new AbortController();
    say('Thinking about this move…');
    try {
      const text = await stream('coach-note', request, t => { if (mine === ctrl) body.replaceChildren(...rich(t)); }, mine.signal);
      if (text.trim()) remember(id, text.trim());
    } catch (e) { if (e.name !== 'AbortError' && mine === ctrl) say(e.message); }
  };
  if (auto || wanted === key) timer = setTimeout(get, 450); // stepping through quickly asks nothing
  else body.replaceChildren(el('button', { onclick: () => { wanted = key; get(); } }, `Explain ${label}`));
}

let talk = [], talkRun = 0;
export function newGame() { talk = []; talkRun++; $('coach-talk').replaceChildren(); }

export async function setup(context, redraw) {
  const s = await online;
  if (!s?.teacher) return;
  ready = true;
  $('coach').hidden = false;
  $('coach-auto').checked = auto;
  $('coach-auto').onchange = e => { auto = e.target.checked; write('coach-auto', auto ? '1' : '0'); shown = null; redraw(); };
  let busy = false;
  const ask = async (content, label) => {
    if (busy) return;
    busy = true;
    const run = talkRun, answer = el('div', { className: 'answer' }, el('p', { className: 'wait' }, 'Thinking…'));
    $('coach-talk').append(el('p', { className: 'asked' }, label), answer);
    talk.push({ role: 'user', content });
    try {
      const text = await stream('teacher', { messages: talk.slice(-20) }, t => answer.replaceChildren(...rich(t)));
      if (run === talkRun) talk.push({ role: 'assistant', content: text || '(no answer)' });
    } catch (e) {
      answer.replaceChildren(el('p', { className: 'bad' }, e.message));
      if (run === talkRun) talk.pop();
    }
    busy = false;
  };
  $('coach-form').onsubmit = e => {
    e.preventDefault();
    const q = $('coach-question').value.trim();
    if (!q || busy) return;
    $('coach-question').value = '';
    ask(`${context()}\n\nStudent's question: ${q}`, q);
  };
  $('coach-lessons').onclick = () => ask(`${context(true)}\n\nWhat are the two or three key lessons from this game for the student?`, 'Key lessons from this game');
  redraw();
}
