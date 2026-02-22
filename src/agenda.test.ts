import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return { ...actual, appendFileSync: vi.fn(), existsSync: vi.fn(() => true) };
});

import { initDb, closeDb } from './memory.js';
import { addAgendaItem, getNextPendingItem, getOpenItems, appendWorkLog, getWorkLog, updateAgendaItem, getAgendaItem, getAllAgendaItems } from './agenda.js';

beforeEach(() => {
  process.env.DB_PATH = ':memory:';
  initDb();
});

afterEach(() => {
  closeDb();
});

describe('addAgendaItem', () => {
  it('adds item with domain', () => {
    const { item } = addAgendaItem('test task', 3, undefined, 5, 'technical');
    expect(item.summary).toBe('test task');
    expect(item.domain).toBe('technical');
    expect(item.status).toBe('pending');
  });

  it('evicts lowest priority when at capacity', () => {
    addAgendaItem('low', 1, undefined, 2);
    addAgendaItem('medium', 3, undefined, 2);
    const { evicted } = addAgendaItem('high', 5, undefined, 2);
    expect(evicted).toBeTruthy();
    expect(evicted!.summary).toBe('low');
  });

  it('sets domain to null when not provided', () => {
    const { item } = addAgendaItem('no domain', 2);
    expect(item.domain).toBeNull();
  });
});

describe('getNextPendingItem', () => {
  it('returns highest priority pending item', () => {
    addAgendaItem('low', 1);
    addAgendaItem('high', 5);
    addAgendaItem('medium', 3);
    const next = getNextPendingItem();
    expect(next!.summary).toBe('high');
  });

  it('returns null when empty', () => {
    expect(getNextPendingItem()).toBeNull();
  });
});

describe('getOpenItems', () => {
  it('returns pending, active, blocked items', () => {
    addAgendaItem('task1', 1);
    addAgendaItem('task2', 2);
    const open = getOpenItems();
    expect(open).toHaveLength(2);
  });
});

describe('workLog', () => {
  it('appends and retrieves work log entries', () => {
    const { item } = addAgendaItem('task', 1);
    appendWorkLog(item.id, 'Step 0: started');
    appendWorkLog(item.id, 'Step 1: tool call');
    const log = getWorkLog(item.id);
    expect(log).toHaveLength(2);
    expect(log[0].step).toBe(0);
    expect(log[1].step).toBe(1);
  });

  it('supports explicit step numbers', () => {
    const { item } = addAgendaItem('task', 1);
    appendWorkLog(item.id, 'manual step', 5);
    const log = getWorkLog(item.id);
    expect(log[0].step).toBe(5);
  });
});

describe('updateAgendaItem', () => {
  it('updates status', () => {
    const { item } = addAgendaItem('task', 3);
    updateAgendaItem(item.id, { status: 'active' });
    expect(getAgendaItem(item.id)!.status).toBe('active');
  });

  it('updates multiple fields at once', () => {
    const { item } = addAgendaItem('task', 1);
    updateAgendaItem(item.id, { priority: 5, notes: 'note', summary: 'updated' });
    const updated = getAgendaItem(item.id)!;
    expect(updated.priority).toBe(5);
    expect(updated.notes).toBe('note');
    expect(updated.summary).toBe('updated');
  });

  it('updates result field', () => {
    const { item } = addAgendaItem('task', 1);
    updateAgendaItem(item.id, { result: 'finished output' });
    expect(getAgendaItem(item.id)!.result).toBe('finished output');
  });
});

describe('getAgendaItem', () => {
  it('returns null for non-existent id', () => {
    expect(getAgendaItem('nonexistent')).toBeNull();
  });
});

describe('getAllAgendaItems', () => {
  it('returns all items regardless of status', () => {
    const { item } = addAgendaItem('task1', 1);
    addAgendaItem('task2', 2);
    updateAgendaItem(item.id, { status: 'done' });
    expect(getAllAgendaItems()).toHaveLength(2);
  });
});

describe('eviction with result set', () => {
  it('evicts as done when result exists', () => {
    const { item: first } = addAgendaItem('first', 1, undefined, 2);
    updateAgendaItem(first.id, { result: 'partial result' });
    addAgendaItem('second', 2, undefined, 2);
    const { evicted, evictedAction } = addAgendaItem('third', 3, undefined, 2);
    expect(evicted).toBeTruthy();
    expect(evictedAction).toBe('done');
  });
});
