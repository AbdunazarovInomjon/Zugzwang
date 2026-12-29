// Accounts, saved players, reviewed games and puzzle progress in Cloudflare D1.
import { createHash, randomBytes } from "node:crypto";
import { SCHEMA } from "./schema";

export interface User { id: string; email: string; name: string; password_hash: string; puzzles: string | null }
export interface Player { id: string; source: string; username: string; games: number }
export interface Report { text: string; games: number; created_at: string }

const id = () => randomBytes(12).toString("hex");
const now = () => new Date().toISOString();
const SESSION_DAYS = 30;
export const MAX_PLAYERS = 20;
const MAX_REVIEWS = 200; // for each player
// Only a hash of the cookie is stored, so a copy of the database can't be used to sign in.
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export class Store {
  constructor(private db: D1Database) {}
  private stmt(sql: string, ...args: unknown[]) {
    return this.db.prepare(sql).bind(...args);
  }

  async init() {
    await this.db.batch(SCHEMA.map((sql) => this.db.prepare(sql)));
  }

  async createUser(email: string, name: string, hash: string): Promise<User | null> {
    const u = { id: id(), email, name, password_hash: hash, puzzles: null };
    const r = await this.stmt("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?,?,?,?,?) ON CONFLICT (email) DO NOTHING", u.id, email, name, hash, now()).run();
    return r.meta.changes ? u : null;
  }
  userByEmail(email: string) {
    return this.stmt("SELECT * FROM users WHERE email=?", email).first<User>();
  }
  async deleteUser(uid: string) {
    await this.stmt("DELETE FROM users WHERE id=?", uid).run();
  }

  async createSession(uid: string) {
    const token = randomBytes(32).toString("hex");
    await this.db.batch([
      this.stmt("DELETE FROM sessions WHERE user_id=? AND expires_at < ?", uid, now()),
      this.stmt("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)", tokenHash(token), uid, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString()),
    ]);
    return token;
  }
  sessionUser(token: string) {
    return this.stmt("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at > ?", tokenHash(token), now()).first<User>();
  }
  async deleteSession(token: string) {
    await this.stmt("DELETE FROM sessions WHERE token_hash=?", tokenHash(token)).run();
  }

  async players(uid: string) {
    return (await this.stmt(
      `SELECT p.id, p.source, p.username, (SELECT count(*) FROM reviews r WHERE r.player_id=p.id) AS games
       FROM players p WHERE p.user_id=? ORDER BY p.created_at, p.rowid`, uid).all<Player>()).results;
  }
  /** Adds the player, or finds the one already saved. Null when the account is full. */
  async addPlayer(uid: string, source: string, username: string): Promise<Player | null> {
    await this.stmt(
      `INSERT INTO players (id, user_id, source, username, created_at)
       SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM players WHERE user_id=?) < ?
       ON CONFLICT (user_id, source, username) DO NOTHING`,
      id(), uid, source, username, now(), uid, MAX_PLAYERS).run();
    return (await this.players(uid)).find((p) => p.source === source && p.username.toLowerCase() === username.toLowerCase()) ?? null;
  }
  async player(uid: string, pid: string) {
    return this.stmt("SELECT id, source, username FROM players WHERE id=? AND user_id=?", pid, uid).first<Player>();
  }
  async deletePlayer(uid: string, pid: string) {
    await this.stmt("DELETE FROM players WHERE id=? AND user_id=?", pid, uid).run();
  }

  async saveReview(pid: string, key: string, summary: string) {
    await this.db.batch([
      this.stmt(
        `INSERT INTO reviews (player_id, game_key, summary, saved_at) VALUES (?,?,?,?)
         ON CONFLICT (player_id, game_key) DO UPDATE SET summary=excluded.summary, saved_at=excluded.saved_at`,
        pid, key, summary, now()),
      this.stmt("DELETE FROM reviews WHERE player_id=? AND game_key NOT IN (SELECT game_key FROM reviews WHERE player_id=? ORDER BY saved_at DESC LIMIT ?)", pid, pid, MAX_REVIEWS),
    ]);
  }
  async reviews(pid: string) {
    const { results } = await this.stmt("SELECT summary FROM reviews WHERE player_id=? ORDER BY saved_at DESC", pid).all<{ summary: string }>();
    return results.map((r) => JSON.parse(r.summary));
  }
  report(pid: string) {
    return this.stmt("SELECT report AS text, report_games AS games, report_at AS created_at FROM players WHERE id=? AND report IS NOT NULL", pid).first<Report>();
  }
  async saveReport(pid: string, text: string, games: number) {
    await this.stmt("UPDATE players SET report=?, report_games=?, report_at=? WHERE id=?", text, games, now(), pid).run();
  }

  async mistakes(uid: string) {
    const { results } = await this.stmt(
      `SELECT json_extract(r.summary, '$.myElo') AS elo, json_extract(r.summary, '$.mistakes') AS mistakes
       FROM reviews r JOIN players p ON p.id=r.player_id WHERE p.user_id=? ORDER BY r.saved_at DESC LIMIT 200`, uid).all<{ elo: number | null; mistakes: string }>();
    return results.map((r) => ({ myElo: r.elo ?? undefined, mistakes: JSON.parse(r.mistakes) }));
  }
  async savePuzzles(uid: string, stats: string) {
    await this.stmt("UPDATE users SET puzzles=? WHERE id=?", stats, uid).run();
  }
}
