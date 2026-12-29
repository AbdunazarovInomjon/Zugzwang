// D1 (SQLite) tables, created on first use.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    password_hash TEXT NOT NULL, puzzles TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL, username TEXT NOT NULL COLLATE NOCASE, created_at TEXT NOT NULL,
    report TEXT, report_games INTEGER, report_at TEXT,
    UNIQUE (user_id, source, username))`,
  `CREATE TABLE IF NOT EXISTS reviews (
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    game_key TEXT NOT NULL, summary TEXT NOT NULL, saved_at TEXT NOT NULL,
    PRIMARY KEY (player_id, game_key))`,
];
