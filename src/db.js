'use strict';
const Database = require('better-sqlite3');
const path     = require('path');

let db;

function getDb() {
  if (!db) throw new Error('Database not initialised — call initDb() first');
  return db;
}

async function initDb() {
  const dbPath = process.env.SQLITE_PATH || path.join(__dirname, '..', 'data', 'dgi.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id         TEXT PRIMARY KEY,
      messages   TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS processed_emails (
      message_id   TEXT PRIMARY KEY,
      processed_at TEXT NOT NULL DEFAULT (datetime('now')),
      action       TEXT
    );

    CREATE TABLE IF NOT EXISTS job_log (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      job_type     TEXT NOT NULL,
      reference_id TEXT,
      status       TEXT NOT NULL DEFAULT 'pending',
      payload      TEXT,
      result       TEXT,
      error        TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_job_log_ref ON job_log(reference_id);
    CREATE INDEX IF NOT EXISTS idx_job_log_status ON job_log(status, created_at);

    CREATE TABLE IF NOT EXISTS gmail_watch (
      id              INTEGER PRIMARY KEY CHECK (id = 1),
      history_id      TEXT,
      expiration      TEXT,
      registered_at   TEXT
    );
  `);

  console.log('[db] initialised at', dbPath);
}

// ── Processed emails (deduplication) ──────────────────────────────────────────
function isEmailProcessed(messageId) {
  return !!getDb().prepare('SELECT 1 FROM processed_emails WHERE message_id = ?').get(messageId);
}

function markEmailProcessed(messageId, action) {
  getDb()
    .prepare('INSERT OR IGNORE INTO processed_emails (message_id, action) VALUES (?, ?)')
    .run(messageId, action || null);
}

// ── Job log ───────────────────────────────────────────────────────────────────
function logJob(jobType, referenceId, payload) {
  const info = getDb()
    .prepare('INSERT INTO job_log (job_type, reference_id, payload) VALUES (?, ?, ?)')
    .run(jobType, referenceId || null, payload ? JSON.stringify(payload) : null);
  return info.lastInsertRowid;
}

function updateJob(id, status, result, error) {
  getDb().prepare(`
    UPDATE job_log
    SET status = ?, result = ?, error = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(status, result ? JSON.stringify(result) : null, error || null, id);
}

// ── Gmail watch state ─────────────────────────────────────────────────────────
function saveWatchState(historyId, expiration) {
  getDb().prepare(`
    INSERT INTO gmail_watch (id, history_id, expiration, registered_at)
    VALUES (1, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      history_id    = excluded.history_id,
      expiration    = excluded.expiration,
      registered_at = excluded.registered_at
  `).run(String(historyId), String(expiration));
}

function getWatchState() {
  return getDb().prepare('SELECT * FROM gmail_watch WHERE id = 1').get();
}

// ── Chat sessions ─────────────────────────────────────────────────────────────

function getChatSession(id) {
  const row = getDb().prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
  if (!row) return null;
  try {
    return { id: row.id, messages: JSON.parse(row.messages), createdAt: row.created_at, updatedAt: row.updated_at };
  } catch {
    return { id: row.id, messages: [], createdAt: row.created_at, updatedAt: row.updated_at };
  }
}

function saveChatSession(id, messages) {
  getDb().prepare(`
    INSERT INTO chat_sessions (id, messages, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      messages   = excluded.messages,
      updated_at = excluded.updated_at
  `).run(id, JSON.stringify(messages));
}

function deleteChatSession(id) {
  getDb().prepare('DELETE FROM chat_sessions WHERE id = ?').run(id);
}

module.exports = {
  initDb,
  isEmailProcessed, markEmailProcessed,
  logJob, updateJob,
  saveWatchState, getWatchState,
  getChatSession, saveChatSession, deleteChatSession,
};
