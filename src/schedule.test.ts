import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return { ...actual, appendFileSync: vi.fn(), existsSync: vi.fn(() => true) };
});

import { initDb, closeDb, getDb } from './memory.js';
import { initSchedules, createSchedule, getSchedule, getAllSchedules, updateSchedule, deleteSchedule, toggleSchedule, getDueSchedules, markScheduleRun } from './schedule.js';

beforeEach(() => {
  process.env.DB_PATH = ':memory:';
  initDb();
  initSchedules();
});

afterEach(() => {
  closeDb();
});

describe('createSchedule', () => {
  it('creates a schedule with computed next_run', () => {
    const sched = createSchedule('check logs', '0 9 * * *', 'technical', 3);
    expect(sched.id).toBeTruthy();
    expect(sched.description).toBe('check logs');
    expect(sched.cron_expression).toBe('0 9 * * *');
    expect(sched.domain).toBe('technical');
    expect(sched.enabled).toBe(1);
    expect(sched.next_run).toBeGreaterThan(Date.now());
  });

  it('throws on invalid cron expression', () => {
    expect(() => createSchedule('bad', 'not a cron')).toThrow();
  });
});

describe('getAllSchedules', () => {
  it('returns schedules ordered by next_run', () => {
    createSchedule('daily', '0 9 * * *');
    createSchedule('hourly', '0 * * * *');
    const all = getAllSchedules();
    expect(all).toHaveLength(2);
    expect(all[0].next_run).toBeLessThanOrEqual(all[1].next_run);
  });
});

describe('updateSchedule', () => {
  it('updates description', () => {
    const sched = createSchedule('old', '0 9 * * *');
    updateSchedule(sched.id, { description: 'new' });
    expect(getSchedule(sched.id)!.description).toBe('new');
  });

  it('recomputes next_run when cron changes', () => {
    const sched = createSchedule('task', '0 9 * * *');
    const oldNext = sched.next_run;
    updateSchedule(sched.id, { cron_expression: '0 */2 * * *' });
    const updated = getSchedule(sched.id)!;
    expect(updated.next_run).not.toBe(oldNext);
  });
});

describe('deleteSchedule', () => {
  it('removes the schedule', () => {
    const sched = createSchedule('task', '0 9 * * *');
    deleteSchedule(sched.id);
    expect(getSchedule(sched.id)).toBeNull();
  });
});

describe('toggleSchedule', () => {
  it('flips enabled flag', () => {
    const sched = createSchedule('task', '0 9 * * *');
    expect(sched.enabled).toBe(1);
    const toggled = toggleSchedule(sched.id)!;
    expect(toggled.enabled).toBe(0);
    const reToggled = toggleSchedule(sched.id)!;
    expect(reToggled.enabled).toBe(1);
  });
});

describe('getDueSchedules', () => {
  it('returns only enabled past-due schedules', () => {
    const sched = createSchedule('task', '0 9 * * *');
    getDb()
      .prepare('UPDATE schedules SET next_run = ? WHERE id = ?')
      .run(Date.now() - 60000, sched.id);
    const due = getDueSchedules();
    expect(due).toHaveLength(1);
  });

  it('excludes disabled schedules', () => {
    const sched = createSchedule('task', '0 9 * * *');
    getDb()
      .prepare('UPDATE schedules SET next_run = ?, enabled = 0 WHERE id = ?')
      .run(Date.now() - 60000, sched.id);
    expect(getDueSchedules()).toHaveLength(0);
  });
});

describe('markScheduleRun', () => {
  it('updates last_run and recomputes next_run', () => {
    const sched = createSchedule('task', '0 9 * * *');
    markScheduleRun(sched.id);
    const updated = getSchedule(sched.id)!;
    expect(updated.last_run).toBeTruthy();
    expect(updated.next_run).toBeGreaterThan(Date.now());
  });
});
