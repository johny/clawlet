import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock fs for memory.ts JSONL writes
vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return { ...actual, appendFileSync: vi.fn(), existsSync: vi.fn(() => true) };
});

// Mock fs/promises for personality/rules YAML loading
vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
  return { ...actual, readFile: vi.fn() };
});

// Mock LLM
vi.mock('./llm.js', () => ({
  complete: vi.fn(),
}));

// Mock tools
vi.mock('./tools.js', () => ({
  TOOLS: [{ name: 'mock_tool', description: 'mock', parameters: { type: 'object', properties: {} } }],
  executeTool: vi.fn(),
}));

// Mock schedule module
vi.mock('./schedule.js', () => ({
  initSchedules: vi.fn(),
  getDueSchedules: vi.fn(() => []),
  markScheduleRun: vi.fn(),
}));

import { readFile } from 'fs/promises';
import { complete } from './llm.js';
import { executeTool } from './tools.js';
import { getDueSchedules, markScheduleRun } from './schedule.js';
import { initDb, closeDb, appendEpisodic, getPersonalityAsObject, addTokens, upsertSemantic, getAllSemanticFacts, upsertPersonalityKey, getRecentEpisodic, episodicTokenCount, markEpisodicConsolidated } from './memory.js';
import { addAgendaItem, getOpenItems, getAllAgendaItems, getWorkLog } from './agenda.js';
import { initAgent, processFastPath, startDeepWorker, startConsolidationLoop } from './agent.js';
import type { CompletionResult, ReplyEvent, StatusEvent, WorklogEvent } from './types.js';

const mockComplete = vi.mocked(complete);
const mockReadFile = vi.mocked(readFile);
const mockExecuteTool = vi.mocked(executeTool);
const mockGetDueSchedules = vi.mocked(getDueSchedules);
const mockMarkScheduleRun = vi.mocked(markScheduleRun);

const PERSONALITY_YAML = `
name: "TestBot"
tone: "dry"
interests: ["testing"]
values: ["correctness"]
quirks: ["talks in third person"]
never: ["lying"]
`;

const RULES_YAML = `
active_hours: "00:00-23:59"
think_interval_minutes: 1
max_daily_tokens: 50000
forbidden_topics: []
personality_lock: false
working_memory_cap: 5
deep_work_timeout_minutes: 10
confidence_decay_cycles: 20
confidence_decay_rate: 0.1
confidence_archive_below: 0.2
`;

beforeEach(() => {
  process.env.DB_PATH = ':memory:';
  initDb();
  mockReadFile.mockImplementation(async (path: unknown) => {
    const p = String(path);
    if (p.includes('personality')) return PERSONALITY_YAML as unknown as Buffer;
    if (p.includes('rules')) return RULES_YAML as unknown as Buffer;
    throw new Error(`Unexpected readFile: ${p}`);
  });
  mockGetDueSchedules.mockReturnValue([]);
});

afterEach(() => {
  closeDb();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// Helper: advance fake timers and flush all microtasks
async function advanceAndFlush(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  // Flush remaining microtasks
  for (let i = 0; i < 10; i++) {
    await vi.advanceTimersByTimeAsync(1);
  }
}

// --- Regex tests ---

describe('greeting short-circuit regex', () => {
  const GREETING_RE = /^\s*(hi|hello|hey|good\s+(morning|afternoon|evening|night)|howdy|sup|yo|what'?s?\s*up)\s*[!?.]*\s*$/i;

  it('matches simple greetings', () => {
    expect(GREETING_RE.test('hi')).toBe(true);
    expect(GREETING_RE.test('Hello!')).toBe(true);
    expect(GREETING_RE.test('hey')).toBe(true);
    expect(GREETING_RE.test('Yo')).toBe(true);
    expect(GREETING_RE.test('sup')).toBe(true);
    expect(GREETING_RE.test("what's up")).toBe(true);
    expect(GREETING_RE.test('whats up')).toBe(true);
    expect(GREETING_RE.test('good morning')).toBe(true);
    expect(GREETING_RE.test('Good Evening!')).toBe(true);
  });

  it('does not match complex messages', () => {
    expect(GREETING_RE.test('hi, can you help me?')).toBe(false);
    expect(GREETING_RE.test('hello world')).toBe(false);
    expect(GREETING_RE.test('hey there')).toBe(false);
    expect(GREETING_RE.test('I said hello')).toBe(false);
  });
});

describe('cancellation short-circuit regex', () => {
  const CANCEL_RE = /^\s*(never\s*mind|forget\s*(it|about\s*it)|cancel\s*(that|it)?|nvm)\s*[!?.]*\s*$/i;

  it('matches cancellation phrases', () => {
    expect(CANCEL_RE.test('never mind')).toBe(true);
    expect(CANCEL_RE.test('forget it')).toBe(true);
    expect(CANCEL_RE.test('forget about it')).toBe(true);
    expect(CANCEL_RE.test('cancel that')).toBe(true);
    expect(CANCEL_RE.test('cancel it')).toBe(true);
    expect(CANCEL_RE.test('cancel')).toBe(true);
    expect(CANCEL_RE.test('nvm')).toBe(true);
    expect(CANCEL_RE.test('NVM!')).toBe(true);
  });

  it('does not match non-cancellations', () => {
    expect(CANCEL_RE.test('never mind the bollocks')).toBe(false);
    expect(CANCEL_RE.test('I want to cancel my subscription')).toBe(false);
    expect(CANCEL_RE.test("don't forget it")).toBe(false);
  });
});

// --- initAgent ---

describe('initAgent', () => {
  it('seeds personality table from YAML', async () => {
    await initAgent();
    const p = getPersonalityAsObject();
    expect(p.name).toBe('TestBot');
    expect(p.tone).toBe('dry');
    expect(p.interests).toBe('testing');
    expect(p.values).toBe('correctness');
    expect(p.never).toBe('["lying"]');
  });

  it('does not overwrite existing personality', async () => {
    await initAgent();
    upsertPersonalityKey('name', 'CustomName', 'user override');
    await initAgent();
    expect(getPersonalityAsObject().name).toBe('CustomName');
  });
});

// --- processFastPath ---

describe('processFastPath', () => {
  beforeEach(async () => {
    await initAgent();
  });

  it('short-circuits greetings without LLM call', async () => {
    const replies: ReplyEvent[] = [];
    await processFastPath('hi', 'test', 'msg1', (e) => replies.push(e));
    expect(replies).toHaveLength(1);
    expect(replies[0].content).toContain('Hey');
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it('short-circuits cancellations without LLM call', async () => {
    const replies: ReplyEvent[] = [];
    await processFastPath('nvm', 'test', 'msg2', (e) => replies.push(e));
    expect(replies).toHaveLength(1);
    expect(replies[0].content).toContain('never mind');
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it('calls LLM for non-trivial messages and returns triage reply', async () => {
    mockComplete.mockResolvedValue({
      content: '{"reply":"I can help with that","needsDeepWork":false,"taskSummary":"","priority":1,"domain":"general"}',
    } as CompletionResult);

    const replies: ReplyEvent[] = [];
    await processFastPath('How do I sort an array?', 'test', 'msg3', (e) => replies.push(e));
    expect(replies).toHaveLength(1);
    expect(replies[0].content).toBe('I can help with that');
    expect(mockComplete).toHaveBeenCalledOnce();
  });

  it('promotes to agenda when needsDeepWork is true', async () => {
    mockComplete.mockResolvedValue({
      content: '{"reply":"On it","needsDeepWork":true,"taskSummary":"research sorting","priority":3,"domain":"technical"}',
    } as CompletionResult);

    await processFastPath('Research sorting algorithms', 'test', 'msg4', () => {});
    const items = getOpenItems();
    expect(items).toHaveLength(1);
    expect(items[0].summary).toBe('research sorting');
    expect(items[0].domain).toBe('technical');
  });

  it('refuses when token limit exceeded', async () => {
    addTokens(999999);
    const replies: ReplyEvent[] = [];
    await processFastPath('test', 'test', 'msg5', (e) => replies.push(e));
    expect(replies[0].content).toContain('token limit');
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it('handles invalid JSON from LLM gracefully', async () => {
    mockComplete.mockResolvedValue({ content: 'Sorry, I cannot format' } as CompletionResult);
    const replies: ReplyEvent[] = [];
    await processFastPath('test question', 'test', 'msg6', (e) => replies.push(e));
    expect(replies[0].content).toBe('Sorry, I cannot format');
  });

  it('sends eviction notice when agenda is full', async () => {
    for (let i = 0; i < 5; i++) addAgendaItem(`task${i}`, i + 1);
    mockComplete.mockResolvedValue({
      content: '{"reply":"Working on it","needsDeepWork":true,"taskSummary":"new task","priority":5,"domain":"general"}',
    } as CompletionResult);

    const replies: ReplyEvent[] = [];
    await processFastPath('do something big', 'test', 'msg7', (e) => replies.push(e));
    expect(replies.length).toBeGreaterThanOrEqual(2);
    expect(replies.some((r) => r.content.includes('Agenda full'))).toBe(true);
  });

  it('includes semantic facts in fast path context', async () => {
    upsertSemantic({ category: 'preference', content: 'User likes TypeScript', confidence: 0.95 });

    let capturedMessages: unknown[] = [];
    mockComplete.mockImplementation(async (_tier, msgs) => {
      capturedMessages = [...(msgs as unknown[])];
      return { content: '{"reply":"noted","needsDeepWork":false,"taskSummary":"","priority":1,"domain":"general"}' } as CompletionResult;
    });

    await processFastPath('tell me about my preferences', 'test', 'msgFacts', () => {});

    const joined = capturedMessages.map((m) => JSON.stringify(m)).join(' ');
    expect(joined).toContain('User likes TypeScript');
  });

  it('handles LLM timeout gracefully', async () => {
    mockComplete.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 600));
      return { content: '{"reply":"delayed","needsDeepWork":false,"taskSummary":"","priority":1,"domain":"general"}' } as CompletionResult;
    });

    const replies: ReplyEvent[] = [];
    await processFastPath('complex question', 'test', 'msg8', (e) => replies.push(e));
    expect(replies[0].content).toContain('think');
  });
});

// --- Domain routing ---

describe('triage domain routing', () => {
  beforeEach(async () => {
    await initAgent();
  });

  it('defaults to general for invalid domain', async () => {
    mockComplete.mockResolvedValue({
      content: '{"reply":"ok","needsDeepWork":true,"taskSummary":"task","priority":1,"domain":"invalid_domain"}',
    } as CompletionResult);
    await processFastPath('test', 'test', 'msg9', () => {});
    expect(getOpenItems()[0].domain).toBe('general');
  });

  it('preserves valid domain', async () => {
    mockComplete.mockResolvedValue({
      content: '{"reply":"ok","needsDeepWork":true,"taskSummary":"task","priority":1,"domain":"creative"}',
    } as CompletionResult);
    await processFastPath('test', 'test', 'msg10', () => {});
    expect(getOpenItems()[0].domain).toBe('creative');
  });
});

// --- Deep Worker (using fake timers to control infinite loop) ---

describe('startDeepWorker', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await initAgent();
  });

  it('processes a pending agenda item to completion', async () => {
    addAgendaItem('deep task', 3, undefined, 5, 'technical');

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { content: 'Deep result for the task' } as CompletionResult;
      // Coherence check
      return { content: '{"stillRelevant": true, "reason": "yes"}' } as CompletionResult;
    });

    const replies: ReplyEvent[] = [];
    const statuses: StatusEvent[] = [];
    const worklogs: WorklogEvent[] = [];
    void startDeepWorker(
      (e) => replies.push(e),
      (e) => statuses.push(e),
      (e) => worklogs.push(e),
    );

    // Advance past sleep(1000) and let async work resolve
    await advanceAndFlush(1100);

    const doneItem = getAllAgendaItems().find((i) => i.summary === 'deep task');
    expect(doneItem!.status).toBe('done');
    expect(doneItem!.result).toBe('Deep result for the task');
    expect(getWorkLog(doneItem!.id).length).toBeGreaterThanOrEqual(2);
    expect(worklogs.length).toBeGreaterThanOrEqual(1);
    expect(replies.some((r) => r.content === 'Deep result for the task')).toBe(true);
    expect(statuses.some((s) => s.state === 'working')).toBe(true);
    expect(statuses.some((s) => s.state === 'done')).toBe(true);
  });

  it('handles tool calls in deep work', async () => {
    addAgendaItem('tool task', 3);

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: 'Let me check...',
          toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: '/tmp/test' } }],
        } as CompletionResult;
      }
      if (callCount === 2) return { content: 'File contains X' } as CompletionResult;
      return { content: '{"stillRelevant": true}' } as CompletionResult;
    });

    mockExecuteTool.mockResolvedValue({ toolCallId: 'tc1', output: 'file contents here' });

    const worklogs: WorklogEvent[] = [];
    const statuses: StatusEvent[] = [];
    void startDeepWorker(
      () => {},
      (e) => statuses.push(e),
      (e) => worklogs.push(e),
    );

    await advanceAndFlush(1100);

    expect(mockExecuteTool).toHaveBeenCalledWith(expect.objectContaining({ id: 'tc1', name: 'read_file' }));

    const item = getAllAgendaItems().find((i) => i.summary === 'tool task')!;
    expect(item.status).toBe('done');
    expect(getWorkLog(item.id).some((l) => l.content.includes('Tool read_file'))).toBe(true);
  });

  it('cancels stale tasks that fail coherence check', async () => {
    addAgendaItem('stale task', 2);

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { content: 'Done with stale task' } as CompletionResult;
      return { content: '{"stillRelevant": false, "reason": "user moved on"}' } as CompletionResult;
    });

    const statuses: StatusEvent[] = [];
    void startDeepWorker(
      () => {},
      (e) => statuses.push(e),
      () => {},
    );

    await advanceAndFlush(1100);

    const item = getAllAgendaItems().find((i) => i.summary === 'stale task')!;
    expect(item.status).toBe('cancelled');
    expect(item.notes).toContain('Stale');
    expect(statuses.some((s) => s.state === 'cancelled')).toBe(true);
  });

  it('handles deep worker errors gracefully', async () => {
    addAgendaItem('error task', 2);
    mockComplete.mockRejectedValue(new Error('LLM down'));

    const statuses: StatusEvent[] = [];
    void startDeepWorker(
      () => {},
      (e) => statuses.push(e),
      () => {},
    );

    await advanceAndFlush(1100);

    const item = getAllAgendaItems().find((i) => i.summary === 'error task')!;
    expect(item.status).toBe('cancelled');
    expect(item.notes).toContain('Error');
    expect(statuses.some((s) => s.state === 'cancelled')).toBe(true);
  });

  it('cancels item on deep work timeout', async () => {
    addAgendaItem('slow task', 3);

    // Make complete hang forever (simulate timeout)
    mockComplete.mockImplementation(() => new Promise(() => {}));

    const statuses: StatusEvent[] = [];
    void startDeepWorker(
      () => {},
      (e) => statuses.push(e),
      () => {},
    );

    // Advance past sleep(1000) + deep work timeout (10 min = 600000ms)
    await advanceAndFlush(1100);
    await advanceAndFlush(601_000);

    const item = getAllAgendaItems().find((i) => i.summary === 'slow task')!;
    expect(item.status).toBe('cancelled');
    expect(item.notes).toContain('Timed out');
    expect(statuses.some((s) => s.state === 'cancelled')).toBe(true);
  });

  it('defaults to relevant when coherence check returns invalid JSON', async () => {
    addAgendaItem('coherence test', 3);

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { content: 'Deep result' } as CompletionResult;
      // Coherence check: return garbage (not valid JSON)
      return { content: 'not json at all' } as CompletionResult;
    });

    const statuses: StatusEvent[] = [];
    const replies: ReplyEvent[] = [];
    void startDeepWorker(
      (e) => replies.push(e),
      (e) => statuses.push(e),
      () => {},
    );

    await advanceAndFlush(1100);

    // Should default to "relevant" and complete the task as done
    const item = getAllAgendaItems().find((i) => i.summary === 'coherence test')!;
    expect(item.status).toBe('done');
    expect(replies.some((r) => r.content === 'Deep result')).toBe(true);
  });

  it('skips when no pending items', async () => {
    const statuses: StatusEvent[] = [];
    void startDeepWorker(
      () => {},
      (e) => statuses.push(e),
      () => {},
    );

    await advanceAndFlush(2100);

    expect(statuses).toHaveLength(0);
    expect(mockComplete).not.toHaveBeenCalled();
  });
});

// --- Consolidation (using fake timers) ---

describe('startConsolidationLoop', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await initAgent();
  });

  it('extracts facts from unconsolidated episodes', async () => {
    appendEpisodic('user', 'I prefer TypeScript over JavaScript');
    appendEpisodic('assistant', 'Noted, you prefer TypeScript.');

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      // Step 1: Fact extraction
      if (callCount === 1) {
        return {
          content: JSON.stringify({
            facts: [{ category: 'preference', content: 'Prefers TypeScript', confidence: 0.9 }],
            adjustments: [],
          }),
        } as CompletionResult;
      }
      // Step 3: agenda review (no items) — skipped since no open items
      // Step 4: reflection
      return {
        content: JSON.stringify({
          thought: 'User seems to enjoy typed languages',
          personalityUpdates: [],
          neverAdditions: [],
          proactiveMessage: null,
        }),
      } as CompletionResult;
    });

    const thoughts: string[] = [];
    void startConsolidationLoop(
      (t) => thoughts.push(t),
      () => {},
    );

    await advanceAndFlush(61_000);

    const facts = getAllSemanticFacts();
    expect(facts.some((f) => f.content === 'Prefers TypeScript')).toBe(true);
  });

  it('fires due schedules as agenda items', async () => {
    mockGetDueSchedules.mockReturnValue([{ id: 's1', description: 'check logs', cron_expression: '0 9 * * *', domain: 'technical' as const, priority: 3, enabled: 1, next_run: Date.now() - 1000, last_run: null, created_at: Date.now() }]);

    mockComplete.mockResolvedValue({
      content: JSON.stringify({ thought: 'scheduled task fired', personalityUpdates: [], neverAdditions: [], proactiveMessage: null }),
    } as CompletionResult);

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    const items = getAllAgendaItems();
    expect(items.some((i) => i.summary === 'check logs')).toBe(true);
    expect(mockMarkScheduleRun).toHaveBeenCalledWith('s1');
  });

  it('updates personality from reflection', async () => {
    appendEpisodic('user', 'I love concise answers');

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { content: JSON.stringify({ facts: [], adjustments: [] }) } as CompletionResult;
      return {
        content: JSON.stringify({
          thought: 'User values brevity',
          personalityUpdates: [{ key: 'tone', value: 'extremely concise', reason: 'user preference' }],
          neverAdditions: ['verbose explanations'],
          proactiveMessage: null,
        }),
      } as CompletionResult;
    });

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    const p = getPersonalityAsObject();
    expect(p.tone).toBe('extremely concise');
    const never = JSON.parse(p.never) as string[];
    expect(never).toContain('verbose explanations');
  });

  it('sends proactive message from reflection', async () => {
    appendEpisodic('user', 'working on project');

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { content: JSON.stringify({ facts: [], adjustments: [] }) } as CompletionResult;
      return {
        content: JSON.stringify({
          thought: 'Checking in',
          personalityUpdates: [],
          neverAdditions: [],
          proactiveMessage: 'How is the project going?',
        }),
      } as CompletionResult;
    });

    const messages: ReplyEvent[] = [];
    void startConsolidationLoop(
      () => {},
      (e) => messages.push(e),
    );

    await advanceAndFlush(61_000);

    expect(messages.some((m) => m.content === 'How is the project going?' && m.proactive)).toBe(true);
  });

  it('skips steps 3-4 when budget is tight', async () => {
    appendEpisodic('user', 'test');
    addTokens(42500); // 85% of 50000

    mockComplete.mockResolvedValue({
      content: JSON.stringify({ facts: [], adjustments: [] }),
    } as CompletionResult);

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    // Only step 1 (fact extraction) should have been called
    expect(mockComplete).toHaveBeenCalledTimes(1);
  });

  it('reviews open agenda items in step 3', async () => {
    appendEpisodic('user', 'msg');
    addAgendaItem('review me', 2);

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { content: JSON.stringify({ facts: [], adjustments: [] }) } as CompletionResult;
      if (callCount === 2) {
        return { content: JSON.stringify({ updates: [{ summary: 'review me', newPriority: 5 }] }) } as CompletionResult;
      }
      return { content: JSON.stringify({ thought: 'done', personalityUpdates: [], neverAdditions: [], proactiveMessage: null }) } as CompletionResult;
    });

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    const reviewed = getOpenItems().find((i) => i.summary === 'review me');
    expect(reviewed!.priority).toBe(5);
  });

  it('marks stale agenda items as cancelled in step 3', async () => {
    appendEpisodic('user', 'msg');
    addAgendaItem('old stale task', 1);

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { content: JSON.stringify({ facts: [], adjustments: [] }) } as CompletionResult;
      if (callCount === 2) {
        return { content: JSON.stringify({ updates: [{ summary: 'old stale task', stale: true }] }) } as CompletionResult;
      }
      return { content: JSON.stringify({ thought: 'cleaned', personalityUpdates: [], neverAdditions: [], proactiveMessage: null }) } as CompletionResult;
    });

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    const staleItem = getAllAgendaItems().find((i) => i.summary === 'old stale task');
    expect(staleItem!.status).toBe('cancelled');
  });

  it('handles fact extraction with adjustments', async () => {
    upsertSemantic({ category: 'knowledge', content: 'Old fact', confidence: 0.8 });
    appendEpisodic('user', 'Actually that old fact is wrong');

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: JSON.stringify({
            facts: [{ category: 'knowledge', content: 'New fact', confidence: 0.9 }],
            adjustments: [{ content: 'Old fact', newConfidence: 0.3 }],
          }),
        } as CompletionResult;
      }
      return { content: JSON.stringify({ thought: 'adjusted', personalityUpdates: [], neverAdditions: [], proactiveMessage: null }) } as CompletionResult;
    });

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    // Give extra time for multi-step consolidation to complete
    await advanceAndFlush(62_000);

    const facts = getAllSemanticFacts();
    expect(facts.some((f) => f.content === 'New fact')).toBe(true);
    // Old fact confidence adjusted via upsert (category='knowledge' from consolidation code)
    const oldFact = facts.find((f) => f.content === 'Old fact');
    expect(oldFact).toBeTruthy();
    expect(oldFact!.confidence).toBeLessThanOrEqual(0.3);
  });

  it('skips when token budget exhausted', async () => {
    addTokens(999999);

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    expect(mockComplete).not.toHaveBeenCalled();
  });

  it('compacts episodic memory when too large (step 2)', async () => {
    // Fill episodic with enough data to exceed budget * 0.8 token estimate
    // budget is 50000, threshold is 40000 tokens. Each char ≈ 0.25 tokens,
    // so we need ~160000 chars. Use large strings.
    const bigContent = 'x'.repeat(20000);
    for (let i = 0; i < 10; i++) {
      appendEpisodic('user', bigContent);
    }
    // Mark all as consolidated so step 1 doesn't process them
    const recent = getRecentEpisodic(100);
    markEpisodicConsolidated(recent.map((e) => e.id));

    // episodicTokenCount should now be > 40000
    expect(episodicTokenCount()).toBeGreaterThan(40000);

    let callCount = 0;
    mockComplete.mockImplementation(async () => {
      callCount++;
      // Step 2: compaction summary
      if (callCount === 1) return { content: 'Summary of old conversations.' } as CompletionResult;
      // Step 4: reflection (step 3 has no open items)
      return { content: JSON.stringify({ thought: 'compacted', personalityUpdates: [], neverAdditions: [], proactiveMessage: null }) } as CompletionResult;
    });

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(62_000);

    // After compaction, old episodes should be deleted and a compaction summary added
    const afterEps = getRecentEpisodic(200);
    expect(afterEps.some((e) => e.content.includes('[Compacted'))).toBe(true);
    // Token count should be much lower
    expect(episodicTokenCount()).toBeLessThan(40000);
  });

  it('skips consolidation outside active hours', async () => {
    // Use a rules YAML with restrictive hours that exclude current time
    const restrictedRules = `
active_hours: "25:00-25:01"
think_interval_minutes: 1
max_daily_tokens: 50000
forbidden_topics: []
personality_lock: false
working_memory_cap: 5
deep_work_timeout_minutes: 10
confidence_decay_cycles: 20
confidence_decay_rate: 0.1
confidence_archive_below: 0.2
`;
    mockReadFile.mockImplementation(async (path: unknown) => {
      const p = String(path);
      if (p.includes('personality')) return PERSONALITY_YAML as unknown as Buffer;
      if (p.includes('rules')) return restrictedRules as unknown as Buffer;
      throw new Error(`Unexpected readFile: ${p}`);
    });

    // Re-init with restricted hours
    await initAgent();
    appendEpisodic('user', 'should not consolidate');

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    // No LLM calls because outside active hours
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it('handles consolidation errors gracefully', async () => {
    appendEpisodic('user', 'trigger consolidation');
    mockComplete.mockRejectedValue(new Error('LLM exploded'));

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    expect(consoleSpy).toHaveBeenCalledWith('Consolidation error:', expect.any(Error));
    consoleSpy.mockRestore();
  });

  it('skips step 1 when no unconsolidated episodes', async () => {
    // No episodes at all — step 1 should be skipped, steps 3-4 still run

    mockComplete.mockResolvedValue({
      content: JSON.stringify({ thought: 'nothing to extract', personalityUpdates: [], neverAdditions: [], proactiveMessage: null }),
    } as CompletionResult);

    void startConsolidationLoop(
      () => {},
      () => {},
    );

    await advanceAndFlush(61_000);

    // Only step 4 (reflection) should call complete — step 1 skipped, step 3 skipped (no open items)
    expect(mockComplete).toHaveBeenCalledTimes(1);
  });
});

// --- initAgent edge cases ---

describe('initAgent quirks', () => {
  it('seeds quirks when non-empty', async () => {
    await initAgent();
    const p = getPersonalityAsObject();
    expect(p.quirks).toBe('talks in third person');
  });
});

// --- Deep worker with rich context ---

describe('startDeepWorker context assembly', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await initAgent();
  });

  it('includes semantic facts and episodic history in deep context', async () => {
    // Add semantic facts and episodic history before deep work
    upsertSemantic({ category: 'knowledge', content: 'User prefers TypeScript', confidence: 0.9 });
    appendEpisodic('user', 'I need help with my TS project');
    appendEpisodic('assistant', 'Sure, what do you need?');

    addAgendaItem('help with TS project', 3, undefined, 5, 'technical');

    let capturedMessages: unknown[] = [];
    let callCount = 0;
    mockComplete.mockImplementation(async (_tier, msgs) => {
      callCount++;
      if (callCount === 1) {
        capturedMessages = [...(msgs as unknown[])];
        return { content: 'Here is your TypeScript help' } as CompletionResult;
      }
      return { content: '{"stillRelevant": true}' } as CompletionResult;
    });

    void startDeepWorker(
      () => {},
      () => {},
      () => {},
    );

    await advanceAndFlush(1100);

    // Verify that the deep context included semantic facts
    const msgTexts = capturedMessages.map((m) => JSON.stringify(m));
    const joined = msgTexts.join(' ');
    expect(joined).toContain('User prefers TypeScript');
    expect(joined).toContain('I need help with my TS project');
  });

  it('includes notes in deep work task prompt', async () => {
    const { item } = addAgendaItem('task with notes', 3);
    // Manually set notes via direct DB update
    const { updateAgendaItem } = await import('./agenda.js');
    updateAgendaItem(item.id, { notes: 'Check the docs first' });

    let capturedMessages: unknown[] = [];
    let callCount = 0;
    mockComplete.mockImplementation(async (_tier, msgs) => {
      callCount++;
      if (callCount === 1) {
        capturedMessages = [...(msgs as unknown[])];
        return { content: 'Done with noted task' } as CompletionResult;
      }
      return { content: '{"stillRelevant": true}' } as CompletionResult;
    });

    void startDeepWorker(
      () => {},
      () => {},
      () => {},
    );

    await advanceAndFlush(1100);

    const msgTexts = capturedMessages.map((m) => JSON.stringify(m));
    const joined = msgTexts.join(' ');
    expect(joined).toContain('Check the docs first');
  });
});
