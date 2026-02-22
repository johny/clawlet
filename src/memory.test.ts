import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock fs before importing memory
vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return { ...actual, appendFileSync: vi.fn(), existsSync: vi.fn(() => true) };
});

import { appendFileSync } from 'fs';
import { initDb, closeDb, appendEpisodic, getRecentEpisodic, upsertSemantic, getHighConfidenceFacts, getRelevantFacts, decayStaleConfidence, deleteEpisodicBatch, getAllSemanticFacts, getPersonality, upsertPersonalityKey, getPersonalityAsObject, getTokenUsage, addTokens, getStats, getUnconsolidatedEpisodic, getOldestEpisodic, episodicTokenCount, markEpisodicConsolidated, getSemanticFactsByCategory } from './memory.js';

beforeEach(() => {
  process.env.DB_PATH = ':memory:';
  vi.mocked(appendFileSync).mockClear();
  initDb();
});

afterEach(() => {
  closeDb();
});

describe('appendEpisodic', () => {
  it('writes to DB and JSONL', () => {
    const id = appendEpisodic('user', 'hello');
    expect(id).toBeTruthy();
    const recent = getRecentEpisodic(1);
    expect(recent).toHaveLength(1);
    expect(recent[0].content).toBe('hello');
    expect(appendFileSync).toHaveBeenCalled();
  });

  it('includes channel and metadata', () => {
    appendEpisodic('assistant', 'reply', 'dashboard', '{"deepWork":true}');
    const recent = getRecentEpisodic(1);
    expect(recent[0].channel).toBe('dashboard');
    expect(recent[0].metadata).toBe('{"deepWork":true}');
  });
});

describe('deleteEpisodicBatch', () => {
  it('writes compaction marker to JSONL before deletion', () => {
    const id = appendEpisodic('user', 'test');
    vi.mocked(appendFileSync).mockClear();
    deleteEpisodicBatch([id]);
    expect(getRecentEpisodic(10)).toHaveLength(0);
    expect(appendFileSync).toHaveBeenCalledTimes(1);
  });
});

describe('getRelevantFacts', () => {
  it('returns all high-confidence facts for general domain', () => {
    upsertSemantic({ category: 'knowledge', content: 'fact1', confidence: 0.9 });
    upsertSemantic({ category: 'habit', content: 'fact2', confidence: 0.85 });
    const facts = getRelevantFacts('general');
    expect(facts).toHaveLength(2);
  });

  it('filters by domain categories', () => {
    upsertSemantic({ category: 'knowledge', content: 'tech fact', confidence: 0.7 });
    upsertSemantic({ category: 'relationship', content: 'personal fact', confidence: 0.7 });
    const technical = getRelevantFacts('technical');
    expect(technical.some((f) => f.content === 'tech fact')).toBe(true);
    expect(technical.some((f) => f.content === 'personal fact')).toBe(false);
  });

  it('returns all for undefined domain', () => {
    upsertSemantic({ category: 'knowledge', content: 'a', confidence: 0.9 });
    expect(getRelevantFacts(undefined)).toHaveLength(1);
  });
});

describe('decayStaleConfidence', () => {
  it('decays stale facts', () => {
    upsertSemantic({ category: 'knowledge', content: 'old fact', confidence: 0.7 });
    const result = decayStaleConfidence(0, 0.2, 0.2);
    expect(result.decayed).toBe(1);
    const facts = getAllSemanticFacts();
    expect(facts[0].confidence).toBe(0.5);
  });

  it('archives facts below threshold', () => {
    upsertSemantic({ category: 'knowledge', content: 'weak fact', confidence: 0.25 });
    const result = decayStaleConfidence(0, 0.1, 0.2);
    expect(result.archived).toBe(1);
  });

  it('does not decay recently referenced facts', () => {
    upsertSemantic({ category: 'knowledge', content: 'fresh', confidence: 0.9 });
    getHighConfidenceFacts(0.5);
    const result = decayStaleConfidence(99999, 0.1, 0.2);
    expect(result.decayed).toBe(0);
  });
});

describe('getHighConfidenceFacts', () => {
  it('updates last_referenced on retrieval', () => {
    upsertSemantic({ category: 'preference', content: 'likes code', confidence: 0.9 });
    getHighConfidenceFacts();
    const all = getAllSemanticFacts();
    expect(all[0].last_referenced).toBeTruthy();
  });

  it('filters by minimum confidence', () => {
    upsertSemantic({ category: 'knowledge', content: 'low', confidence: 0.3 });
    upsertSemantic({ category: 'knowledge', content: 'high', confidence: 0.9 });
    expect(getHighConfidenceFacts(0.8)).toHaveLength(1);
    expect(getHighConfidenceFacts(0.2)).toHaveLength(2);
  });
});

describe('getSemanticFactsByCategory', () => {
  it('returns only facts in the given category', () => {
    upsertSemantic({ category: 'knowledge', content: 'k1', confidence: 0.9 });
    upsertSemantic({ category: 'habit', content: 'h1', confidence: 0.9 });
    expect(getSemanticFactsByCategory('knowledge')).toHaveLength(1);
    expect(getSemanticFactsByCategory('habit')).toHaveLength(1);
    expect(getSemanticFactsByCategory('nonexistent')).toHaveLength(0);
  });
});

describe('personality', () => {
  it('upserts and retrieves personality entries', () => {
    upsertPersonalityKey('name', 'Claw', 'init');
    upsertPersonalityKey('tone', 'dry', 'init');
    const entries = getPersonality();
    expect(entries).toHaveLength(2);
    expect(entries.find((e) => e.key === 'name')!.value).toBe('Claw');
  });

  it('returns personality as object', () => {
    upsertPersonalityKey('name', 'Claw', 'init');
    const obj = getPersonalityAsObject();
    expect(obj.name).toBe('Claw');
  });

  it('overwrites existing key on upsert', () => {
    upsertPersonalityKey('name', 'Old', 'init');
    upsertPersonalityKey('name', 'New', 'update');
    expect(getPersonalityAsObject().name).toBe('New');
  });
});

describe('token tracking', () => {
  it('starts at zero', () => {
    expect(getTokenUsage()).toBe(0);
  });

  it('adds and accumulates tokens', () => {
    addTokens(100);
    addTokens(50);
    expect(getTokenUsage()).toBe(150);
  });
});

describe('getStats', () => {
  it('returns counts for all tables', () => {
    appendEpisodic('user', 'msg');
    upsertSemantic({ category: 'knowledge', content: 'fact', confidence: 0.9 });
    addTokens(42);
    const stats = getStats();
    expect(stats.episodic).toBe(1);
    expect(stats.semantic).toBe(1);
    expect(stats.tokens).toBe(42);
    expect(stats.agenda).toBe(0);
  });
});

describe('episodic helpers', () => {
  it('getUnconsolidatedEpisodic returns non-consolidated entries', () => {
    const id = appendEpisodic('user', 'raw');
    expect(getUnconsolidatedEpisodic()).toHaveLength(1);
    markEpisodicConsolidated([id]);
    expect(getUnconsolidatedEpisodic()).toHaveLength(0);
  });

  it('getOldestEpisodic returns in chronological order', () => {
    appendEpisodic('user', 'first');
    appendEpisodic('user', 'second');
    const oldest = getOldestEpisodic(10);
    expect(oldest[0].content).toBe('first');
  });

  it('episodicTokenCount estimates token count', () => {
    appendEpisodic('user', 'hello world');
    expect(episodicTokenCount()).toBeGreaterThan(0);
  });
});

describe('getRelevantFacts edge cases', () => {
  it('falls back to high-confidence for unknown domain', () => {
    upsertSemantic({ category: 'knowledge', content: 'fact', confidence: 0.9 });
    const facts = getRelevantFacts('nonexistent_domain');
    expect(facts).toHaveLength(1);
  });
});
