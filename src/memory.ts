// src/memory.ts - SQLite store with 6-table schema

import Database from 'better-sqlite3';
import { ulid } from 'ulid';

import type { EpisodicMessage, SemanticFact, PersonalityEntry } from './types.js';

let _db: Database.Database | null = null;

export function initDb(): void {
  _db = new Database(process.env.DB_PATH || './data/leanclaw.db');
  _db.pragma('journal_mode = WAL');

  _db.exec(`
    CREATE TABLE IF NOT EXISTS episodic (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      channel TEXT,
      metadata TEXT,
      timestamp INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_episodic_time ON episodic(timestamp);

    CREATE TABLE IF NOT EXISTS semantic (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.8,
      source_episode TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(category, content)
    );

    CREATE TABLE IF NOT EXISTS personality (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      reason TEXT
    );

    CREATE TABLE IF NOT EXISTS agenda (
      id TEXT PRIMARY KEY,
      summary TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      priority INTEGER NOT NULL DEFAULT 1,
      parent_id TEXT,
      origin_msg TEXT,
      notes TEXT,
      result TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agenda_status ON agenda(status);

    CREATE TABLE IF NOT EXISTS work_log (
      id TEXT PRIMARY KEY,
      agenda_id TEXT NOT NULL REFERENCES agenda(id),
      step INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      timestamp INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_work_log_agenda ON work_log(agenda_id);

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);
}

export function getDb(): Database.Database {
  if (!_db) throw new Error('Database not initialized. Call initDb() first.');
  return _db;
}

// --- Episodic ---

export function appendEpisodic(role: string, content: string, channel?: string, metadata?: string): string {
  const id = ulid();
  getDb().prepare('INSERT INTO episodic (id, role, content, channel, metadata, timestamp) VALUES (?, ?, ?, ?, ?, ?)').run(id, role, content, channel ?? null, metadata ?? null, Date.now());
  return id;
}

export function getRecentEpisodic(limit = 20): EpisodicMessage[] {
  return getDb().prepare('SELECT * FROM episodic ORDER BY timestamp DESC LIMIT ?').all(limit) as EpisodicMessage[];
}

export function getUnconsolidatedEpisodic(): EpisodicMessage[] {
  return getDb().prepare("SELECT * FROM episodic WHERE metadata IS NULL OR metadata NOT LIKE '%consolidated%' ORDER BY timestamp ASC").all() as EpisodicMessage[];
}

export function getOldestEpisodic(limit = 50): EpisodicMessage[] {
  return getDb().prepare('SELECT * FROM episodic ORDER BY timestamp ASC LIMIT ?').all(limit) as EpisodicMessage[];
}

export function episodicTokenCount(): number {
  const row = getDb().prepare('SELECT SUM(LENGTH(content)) as total FROM episodic').get() as { total: number | null };
  return Math.ceil((row.total || 0) / 4);
}

export function markEpisodicConsolidated(ids: string[]): void {
  if (!ids.length) return;
  const stmt = getDb().prepare("UPDATE episodic SET metadata = COALESCE(metadata || ',', '') || 'consolidated' WHERE id = ?");
  const tx = getDb().transaction(() => { for (const id of ids) stmt.run(id); });
  tx();
}

export function deleteEpisodicBatch(ids: string[]): void {
  if (!ids.length) return;
  const placeholders = ids.map(() => '?').join(',');
  getDb().prepare(`DELETE FROM episodic WHERE id IN (${placeholders})`).run(...ids);
}

// --- Semantic ---

export function upsertSemantic(fact: Omit<SemanticFact, 'id' | 'created_at' | 'updated_at'>): void {
  const now = Date.now();
  getDb().prepare(`INSERT INTO semantic (id, category, content, confidence, source_episode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(category, content) DO UPDATE SET confidence=excluded.confidence, updated_at=excluded.updated_at`).run(ulid(), fact.category, fact.content, fact.confidence, fact.source_episode ?? null, now, now);
}

export function getHighConfidenceFacts(min = 0.8): SemanticFact[] {
  return getDb().prepare('SELECT * FROM semantic WHERE confidence >= ? ORDER BY updated_at DESC').all(min) as SemanticFact[];
}

export function getAllSemanticFacts(): SemanticFact[] {
  return getDb().prepare('SELECT * FROM semantic ORDER BY updated_at DESC').all() as SemanticFact[];
}

export function getSemanticFactsByCategory(cat: string): SemanticFact[] {
  return getDb().prepare('SELECT * FROM semantic WHERE category = ? ORDER BY updated_at DESC').all(cat) as SemanticFact[];
}

// --- Personality ---

export function getPersonality(): PersonalityEntry[] {
  return getDb().prepare('SELECT * FROM personality ORDER BY key').all() as PersonalityEntry[];
}

export function upsertPersonalityKey(key: string, value: string, reason: string): void {
  getDb().prepare('INSERT INTO personality (key, value, updated_at, reason) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, reason=excluded.reason').run(key, value, Date.now(), reason);
}

export function getPersonalityAsObject(): Record<string, string> {
  const rows = getPersonality();
  const obj: Record<string, string> = {};
  for (const row of rows) obj[row.key] = row.value;
  return obj;
}

// --- Token tracking ---

export function getTokenUsage(): number {
  const row = getDb().prepare("SELECT value FROM meta WHERE key = 'tokens'").get() as { value: string } | undefined;
  return row ? parseInt(row.value) : 0;
}

export function addTokens(n: number): void {
  getDb().prepare("INSERT INTO meta (key, value) VALUES ('tokens', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run((getTokenUsage() + n).toString());
}

// --- Stats ---

export function getStats(): { episodic: number; semantic: number; tokens: number; agenda: number } {
  const e = getDb().prepare('SELECT COUNT(*) as n FROM episodic').get() as { n: number };
  const s = getDb().prepare('SELECT COUNT(*) as n FROM semantic').get() as { n: number };
  const a = getDb().prepare('SELECT COUNT(*) as n FROM agenda').get() as { n: number };
  return { episodic: e.n, semantic: s.n, tokens: getTokenUsage(), agenda: a.n };
}

export function closeDb(): void {
  if (_db) { _db.close(); _db = null; }
}
