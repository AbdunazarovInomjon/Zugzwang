// Saved player names and reviewed games: on the server when signed in, otherwise in this browser.
import * as server from './server.js';

const MAX_GAMES = 150;
const read = (k, d) => { try { return JSON.parse(localStorage.getItem('review.' + k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem('review.' + k, JSON.stringify(v)); return true; } catch { return false; } };
const idOf = (source, username) => `${source}:${username.toLowerCase()}`;

export const SOURCES = { chesscom: 'Chess.com', lichess: 'Lichess', pgn: 'PGN' };

const local = {
  players() {
    const games = read('games', []), names = read('players', []);
    return names.map(p => ({ ...p, id: idOf(p.source, p.username), games: games.filter(g => g.player === idOf(p.source, p.username)).length }));
  },
  add(source, username) {
    const names = read('players', []);
    if (!names.some(p => idOf(p.source, p.username) === idOf(source, username))) write('players', [...names, { source, username }]);
  },
  save(source, username, summary) {
    this.add(source, username);
    const player = idOf(source, username);
    let games = [{ player, summary }, ...read('games', []).filter(g => !(g.player === player && g.summary.key === summary.key))].slice(0, MAX_GAMES);
    while (!write('games', games)) { // storage is full: let the oldest games go
      if (games.length < 2) throw new Error('This browser has no room to save games.');
      games = games.slice(0, Math.floor(games.length / 2));
    }
  },
  reviews: id => read('games', []).filter(g => g.player === id).map(g => g.summary),
  remove(id) {
    write('players', read('players', []).filter(p => idOf(p.source, p.username) !== id));
    write('games', read('games', []).filter(g => g.player !== id));
  },
  all: () => read('games', []),
};

export const players = async () => (server.user ? server.players() : local.players());
export const addPlayer = async (source, username) => (server.user ? server.addPlayer(source, username) : local.add(source, username));
export const removePlayer = async id => (server.user ? server.removePlayer(id) : local.remove(id));
export const saveReview = async (source, username, summary) => (server.user ? server.saveReview(source, username, summary) : local.save(source, username, summary));
export const reviews = async id => (server.user ? server.reviews(id) : { reviews: local.reviews(id), report: null });

// Games reviewed before signing in.
export const waiting = () => (server.user ? local.all().length : 0);
export async function moveToAccount() {
  const names = new Map(local.players().map(p => [p.id, p]));
  for (const { player, summary } of local.all().reverse()) {
    const p = names.get(player);
    if (p) await server.saveReview(p.source, p.username, summary);
  }
  write('games', []);
  write('players', []);
}

// Reviewed games that hold mistakes, for the puzzles.
export const mistakes = async () => (server.user ? (await server.puzzles()).games : local.all().map(g => ({ myElo: g.summary.myElo, mistakes: g.summary.mistakes })));
