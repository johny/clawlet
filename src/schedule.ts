// src/schedule.ts - Scheduled task management with cron expressions

import { CronExpressionParser } from 'cron-parser';
import { ulid } from 'ulid';

import { getDb } from './memory.js';
import type { Schedule, Domain } from './types.js';

// --- Schema ---

export function initSchedules(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      cron_expression TEXT NOT NULL,
      domain TEXT NOT NULL DEFAULT 'general',
      priority INTEGER NOT NULL DEFAULT 3,
      enabled INTEGER NOT NULL DEFAULT 1,
      next_run INTEGER NOT NULL,
      last_run INTEGER,
      created_at INTEGER NOT NULL
    );
  `);
}

// --- CRUD ---

export function createSchedule(description: string, cronExpression: string, domain: Domain = 'general', priority = 3): Schedule {
  const id = ulid();
  const now = Date.now();
  const nextRun = computeNextRun(cronExpression);
  getDb().prepare('INSERT INTO schedules (id, description, cron_expression, domain, priority, enabled, next_run, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(id, description, cronExpression, domain, priority, nextRun, now);
  return getSchedule(id)!;
}

export function getSchedule(id: string): Schedule | null {
  return (getDb().prepare('SELECT * FROM schedules WHERE id = ?').get(id) as Schedule) ?? null;
}

export function getAllSchedules(): Schedule[] {
  return getDb().prepare('SELECT * FROM schedules ORDER BY next_run ASC').all() as Schedule[];
}

export function updateSchedule(id: string, updates: Partial<Pick<Schedule, 'description' | 'cron_expression' | 'domain' | 'priority'>>): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  if (updates.description !== undefined) {
    sets.push('description = ?');
    values.push(updates.description);
  }
  if (updates.cron_expression !== undefined) {
    sets.push('cron_expression = ?');
    values.push(updates.cron_expression);
    sets.push('next_run = ?');
    values.push(computeNextRun(updates.cron_expression));
  }
  if (updates.domain !== undefined) {
    sets.push('domain = ?');
    values.push(updates.domain);
  }
  if (updates.priority !== undefined) {
    sets.push('priority = ?');
    values.push(updates.priority);
  }
  if (!sets.length) return;
  values.push(id);
  getDb()
    .prepare(`UPDATE schedules SET ${sets.join(', ')} WHERE id = ?`)
    .run(...values);
}

export function deleteSchedule(id: string): void {
  getDb().prepare('DELETE FROM schedules WHERE id = ?').run(id);
}

export function toggleSchedule(id: string): Schedule | null {
  getDb().prepare('UPDATE schedules SET enabled = CASE WHEN enabled = 1 THEN 0 ELSE 1 END WHERE id = ?').run(id);
  return getSchedule(id);
}

// --- Due-check ---

export function getDueSchedules(): Schedule[] {
  return getDb().prepare('SELECT * FROM schedules WHERE enabled = 1 AND next_run <= ?').all(Date.now()) as Schedule[];
}

export function markScheduleRun(id: string): void {
  const schedule = getSchedule(id);
  if (!schedule) return;
  const nextRun = computeNextRun(schedule.cron_expression);
  getDb().prepare('UPDATE schedules SET last_run = ?, next_run = ? WHERE id = ?').run(Date.now(), nextRun, id);
}

// --- Helpers ---

function computeNextRun(cronExpression: string): number {
  const cron = CronExpressionParser.parse(cronExpression);
  return cron.next().getTime();
}
