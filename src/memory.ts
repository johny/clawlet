// src/memory.ts - SQLite store with 7-table schema + JSONL safety log

import { appendFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, join } from 'path';

import Database from 'better-sqlite3';
import { ulid } from 'ulid';

import type { EpisodicMessage, SemanticFact, PersonalityEntry } from './types.js';

const DATA_DIR = process.env.DATA_DIR || './data';

// --- JSONL Safety Log ---

function getJSONLPath(): string {
  const now = new Date();
  const suffix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return join(DATA_DIR, `episodic-${suffix}.jsonl`);
}

function appendToJSONL(entry: Record<string, unknown>): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  appendFileSync(getJSONLPath(), JSON.stringify(entry) + '\n');
}

let _db: Database.Database | null = null;

export function initDb(): void {
  const dbPath = process.env.DB_PATH || './data/clawlet.db';
  mkdirSync(dirname(dbPath), { recursive: true });
  _db = new Database(dbPath);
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

  // Idempotent migrations
  try {
    _db.exec('ALTER TABLE semantic ADD COLUMN last_referenced INTEGER');
  } catch {
    /* exists */
  }
  try {
    _db.exec('ALTER TABLE agenda ADD COLUMN domain TEXT');
  } catch {
    /* exists */
  }
}

export function getDb(): Database.Database {
  if (!_db) throw new Error('Database not initialized. Call initDb() first.');
  return _db;
}

// --- Episodic ---

export function appendEpisodic(role: string, content: string, channel?: string, metadata?: string): string {
  const id = ulid();
  const timestamp = Date.now();
  getDb()
    .prepare('INSERT INTO episodic (id, role, content, channel, metadata, timestamp) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, role, content, channel ?? null, metadata ?? null, timestamp);
  appendToJSONL({ id, role, content, channel: channel ?? null, metadata: metadata ?? null, timestamp });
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
  const tx = getDb().transaction(() => {
    for (const id of ids) stmt.run(id);
  });
  tx();
}

export function deleteEpisodicBatch(ids: string[]): void {
  if (!ids.length) return;
  appendToJSONL({ type: 'compaction', ids, timestamp: Date.now() });
  const placeholders = ids.map(() => '?').join(',');
  getDb()
    .prepare(`DELETE FROM episodic WHERE id IN (${placeholders})`)
    .run(...ids);
}

// --- Semantic ---

export function upsertSemantic(fact: Omit<SemanticFact, 'id' | 'created_at' | 'updated_at'>): void {
  const now = Date.now();
  getDb()
    .prepare(`INSERT INTO semantic (id, category, content, confidence, source_episode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(category, content) DO UPDATE SET confidence=excluded.confidence, updated_at=excluded.updated_at`)
    .run(ulid(), fact.category, fact.content, fact.confidence, fact.source_episode ?? null, now, now);
}

export function getHighConfidenceFacts(min = 0.8): SemanticFact[] {
  const facts = getDb().prepare('SELECT * FROM semantic WHERE confidence >= ? ORDER BY updated_at DESC').all(min) as SemanticFact[];
  touchLastReferenced(facts);
  return facts;
}

export function getAllSemanticFacts(): SemanticFact[] {
  return getDb().prepare('SELECT * FROM semantic ORDER BY updated_at DESC').all() as SemanticFact[];
}

export function getSemanticFactsByCategory(cat: string): SemanticFact[] {
  return getDb().prepare('SELECT * FROM semantic WHERE category = ? ORDER BY updated_at DESC').all(cat) as SemanticFact[];
}

const DOMAIN_CATEGORIES: Record<string, string[]> = {
  technical: ['knowledge', 'failure', 'preference'],
  personal: ['preference', 'habit', 'relationship'],
  creative: ['preference', 'knowledge'],
  scheduling: ['habit', 'preference'],
};

export function getRelevantFacts(domain?: string): SemanticFact[] {
  if (!domain || domain === 'general') return getHighConfidenceFacts();
  const categories = DOMAIN_CATEGORIES[domain];
  if (!categories?.length) return getHighConfidenceFacts();
  const placeholders = categories.map(() => '?').join(',');
  const facts = getDb()
    .prepare(`SELECT * FROM semantic WHERE confidence >= 0.5 AND category IN (${placeholders}) ORDER BY confidence DESC, updated_at DESC`)
    .all(...categories) as SemanticFact[];
  touchLastReferenced(facts);
  return facts;
}

export function decayStaleConfidence(cycles: number, rate: number, archiveBelow: number): { decayed: number; archived: number } {
  const threshold = Date.now() - cycles * 15 * 60 * 1000;
  const stale = getDb().prepare('SELECT id, confidence FROM semantic WHERE (last_referenced IS NULL OR last_referenced < ?) AND confidence > ?').all(threshold, archiveBelow) as Array<{ id: string; confidence: number }>;
  let decayed = 0;
  let archived = 0;
  const stmt = getDb().prepare('UPDATE semantic SET confidence = ?, updated_at = ? WHERE id = ?');
  const now = Date.now();
  const tx = getDb().transaction(() => {
    for (const fact of stale) {
      const newConf = Math.max(0, +(fact.confidence - rate).toFixed(2));
      stmt.run(newConf, now, fact.id);
      decayed++;
      if (newConf < archiveBelow) archived++;
    }
  });
  tx();
  return { decayed, archived };
}

function touchLastReferenced(facts: SemanticFact[]): void {
  if (!facts.length) return;
  const now = Date.now();
  const stmt = getDb().prepare('UPDATE semantic SET last_referenced = ? WHERE id = ?');
  const tx = getDb().transaction(() => {
    for (const f of facts) stmt.run(now, f.id);
  });
  tx();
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
  getDb()
    .prepare("INSERT INTO meta (key, value) VALUES ('tokens', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run((getTokenUsage() + n).toString());
}

// --- Stats ---

export function getStats(): { episodic: number; semantic: number; tokens: number; agenda: number } {
  const e = getDb().prepare('SELECT COUNT(*) as n FROM episodic').get() as { n: number };
  const s = getDb().prepare('SELECT COUNT(*) as n FROM semantic').get() as { n: number };
  const a = getDb().prepare('SELECT COUNT(*) as n FROM agenda').get() as { n: number };
  return { episodic: e.n, semantic: s.n, tokens: getTokenUsage(), agenda: a.n };
}

export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
