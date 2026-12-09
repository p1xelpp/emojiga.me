import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sqlite3 from 'sqlite3';

const here = path.dirname(fileURLToPath(import.meta.url));
// Set DATABASE_PATH to a persistent Render disk path (for example /var/data/game.sqlite).
const dbPath = process.env.DATABASE_PATH || path.join(here, 'data', 'game.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
// Keep existing local accounts when upgrading from the old root-level layout.
const previousDbPath = path.join(here, '..', 'data', 'game.sqlite');
if (!process.env.DATABASE_PATH && !fs.existsSync(dbPath) && fs.existsSync(previousDbPath)) {
  fs.copyFileSync(previousDbPath, dbPath);
}

export const db = new sqlite3.Database(dbPath);

export function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
      if (error) reject(error);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

export function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
  });
}

export function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
  });
}

export async function initializeDatabase() {
  await run('PRAGMA foreign_keys = ON');
  await run(`CREATE TABLE IF NOT EXISTS Players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    license_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_seen TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);
  await run(`CREATE TABLE IF NOT EXISTS MatchmakingQueue (
    player_id INTEGER PRIMARY KEY,
    queued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY (player_id) REFERENCES Players(id) ON DELETE CASCADE
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_queue_queued_at ON MatchmakingQueue(queued_at)');
  // Queue entries represent live WebSocket sessions; none survive a process restart.
  await run('DELETE FROM MatchmakingQueue');
}
