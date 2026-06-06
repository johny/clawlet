// src/agenda.ts - Working memory CRUD with capacity cap

import { ulid } from 'ulid';

import { getDb } from './memory.js';
import type { AgendaItem, WorkLogEntry } from './types.js';

export interface AddResult {
  item: AgendaItem;
  evicted?: AgendaItem;
  evictedAction?: 'done' | 'cancelled';
}

export function addAgendaItem(summary: string, priority: number, originMsg?: string, cap = 5, domain?: string): AddResult {
  const db = getDb();
  const now = Date.now();
  let evicted: AgendaItem | undefined;
  let evictedAction: 'done' | 'cancelled' | undefined;

  const openItems = db.prepare("SELECT * FROM agenda WHERE status IN ('pending', 'active', 'blocked') ORDER BY priority ASC").all() as AgendaItem[];

  if (openItems.length >= cap) {
    const lowest = openItems[0];
    if (lowest.result) {
      db.prepare("UPDATE agenda SET status = 'done', updated_at = ? WHERE id = ?").run(now, lowest.id);
      evictedAction = 'done';
    } else {
      db.prepare("UPDATE agenda SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now, lowest.id);
      evictedAction = 'cancelled';
    }
    evicted = { ...lowest, status: evictedAction === 'done' ? 'done' : 'cancelled', updated_at: now };
  }

  const id = ulid();
  db.prepare('INSERT INTO agenda (id, summary, status, priority, domain, origin_msg, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, summary, 'pending', priority, domain ?? null, originMsg ?? null, now, now);

  const item = db.prepare('SELECT * FROM agenda WHERE id = ?').get(id) as AgendaItem;
  return { item, evicted, evictedAction };
}

export function getNextPendingItem(): AgendaItem | null {
  return (getDb().prepare("SELECT * FROM agenda WHERE status = 'pending' ORDER BY priority DESC LIMIT 1").get() as AgendaItem) ?? null;
}

export function getOpenItems(): AgendaItem[] {
  return getDb().prepare("SELECT * FROM agenda WHERE status IN ('pending', 'active', 'blocked') ORDER BY priority DESC").all() as AgendaItem[];
}

export function updateAgendaItem(id: string, updates: Partial<Pick<AgendaItem, 'status' | 'priority' | 'notes' | 'result' | 'summary'>>): void {
  const sets: string[] = ['updated_at = ?'];
  const values: unknown[] = [Date.now()];

  if (updates.status !== undefined) {
    sets.push('status = ?');
    values.push(updates.status);
  }
  if (updates.priority !== undefined) {
    sets.push('priority = ?');
    values.push(updates.priority);
  }
  if (updates.notes !== undefined) {
    sets.push('notes = ?');
    values.push(updates.notes);
  }
  if (updates.result !== undefined) {
    sets.push('result = ?');
    values.push(updates.result);
  }
  if (updates.summary !== undefined) {
    sets.push('summary = ?');
    values.push(updates.summary);
  }

  values.push(id);
  getDb()
    .prepare(`UPDATE agenda SET ${sets.join(', ')} WHERE id = ?`)
    .run(...values);
}

export function getAgendaItem(id: string): AgendaItem | null {
  return (getDb().prepare('SELECT * FROM agenda WHERE id = ?').get(id) as AgendaItem) ?? null;
}

export function getAllAgendaItems(): AgendaItem[] {
  return getDb().prepare('SELECT * FROM agenda ORDER BY created_at DESC').all() as AgendaItem[];
}

export function appendWorkLog(agendaId: string, content: string, step?: number): void {
  const id = ulid();
  const resolvedStep = step ?? getNextStep(agendaId);
  getDb().prepare('INSERT INTO work_log (id, agenda_id, step, content, timestamp) VALUES (?, ?, ?, ?, ?)').run(id, agendaId, resolvedStep, content, Date.now());
}

export function getWorkLog(agendaId: string): WorkLogEntry[] {
  return getDb().prepare('SELECT * FROM work_log WHERE agenda_id = ? ORDER BY step ASC').all(agendaId) as WorkLogEntry[];
}

function getNextStep(agendaId: string): number {
  const row = getDb().prepare('SELECT MAX(step) as maxStep FROM work_log WHERE agenda_id = ?').get(agendaId) as { maxStep: number | null };
  return (row.maxStep ?? -1) + 1;
}
