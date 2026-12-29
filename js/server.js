// The optional server (worker/). On plain static hosting there is none, and the page hides what needs it.
const at = path => new URL(`../api/${path}`, import.meta.url);

async function send(path, method = 'GET', body) {
  const r = await fetch(at(path), { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = r.headers.get('content-type')?.includes('json');
  const data = json ? await r.json() : { error: await r.text() };
  if (!r.ok) throw new Error(json || r.status === 429 ? data.error : `The server answered with an error (${r.status}).`);
  return data;
}

// Reads an answer as it is written. onText gets everything so far.
export async function stream(path, body, onText, signal) {
  const r = await fetch(at(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!r.ok || !r.body) {
    const t = await r.text().catch(() => '');
    let error = t;
    try { error = JSON.parse(t).error; } catch { /* plain text */ }
    throw new Error(error || `The coach is unavailable (${r.status}).`);
  }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += dec.decode(value, { stream: true });
    onText(text);
  }
}

// { teacher: boolean } or null when there is no server.
export const online = send('health').then(d => (d.ok ? d : null)).catch(() => null);

export let user = null;
const watchers = new Set();
export const onUser = f => { watchers.add(f); };
function setUser(u) { user = u; watchers.forEach(f => f(u)); }
export const signedIn = online.then(async s => { if (s) setUser((await send('me').catch(() => ({ user: null }))).user); return user; });

export const signUp = async (name, email, password) => setUser((await send('auth/signup', 'POST', { name, email, password })).user);
export const signIn = async (email, password) => setUser((await send('auth/login', 'POST', { email, password })).user);
export const signOut = async () => { await send('auth/logout', 'POST', {}); setUser(null); };
export const deleteUser = async password => { await send('me', 'DELETE', { password }); setUser(null); };
export const players = async () => (await send('players')).players;
export const addPlayer = async (source, username) => (await send('players', 'POST', { source, username })).player;
export const removePlayer = id => send(`players/${id}`, 'DELETE');
export const reviews = id => send(`players/${id}/reviews`);
export const saveReview = (source, username, summary) => send('reviews', 'POST', { source, username, summary });
export const puzzles = () => send('puzzles');
export const savePuzzles = stats => send('puzzles', 'PUT', { stats });
