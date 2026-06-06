// src/agent.ts - Dual-loop cognitive architecture: fast path, deep worker, consolidation

import { readFile } from 'fs/promises';
import { parse } from 'yaml';

import { complete } from './llm.js';
import { TOOLS, executeTool } from './tools.js';
import { appendEpisodic, getRecentEpisodic, getUnconsolidatedEpisodic, getOldestEpisodic, episodicTokenCount, markEpisodicConsolidated, deleteEpisodicBatch, upsertSemantic, getHighConfidenceFacts, getAllSemanticFacts, getRelevantFacts, decayStaleConfidence, upsertPersonalityKey, getPersonalityAsObject, addTokens, getTokenUsage } from './memory.js';
import { addAgendaItem, getNextPendingItem, getOpenItems, updateAgendaItem, appendWorkLog } from './agenda.js';
import { getDueSchedules, markScheduleRun } from './schedule.js';
import type { AgentContext, Domain, Personality, Rules, TriageResult, ReplyEvent, StatusEvent, WorklogEvent, ChatCompletionMessageParam } from './types.js';

let ctx: AgentContext | null = null;

// --- Init ---

export async function initAgent(): Promise<void> {
  const personality = await loadPersonalityYaml();
  const rules = await loadRulesYaml();
  ctx = { personality, rules };

  // Seed personality table from YAML if empty
  const existing = getPersonalityAsObject();
  if (!Object.keys(existing).length) {
    upsertPersonalityKey('name', personality.name, 'seed from yaml');
    upsertPersonalityKey('tone', personality.tone, 'seed from yaml');
    upsertPersonalityKey('interests', personality.interests.join(', '), 'seed from yaml');
    upsertPersonalityKey('values', personality.values.join(', '), 'seed from yaml');
    if (personality.quirks.length) upsertPersonalityKey('quirks', personality.quirks.join(', '), 'seed from yaml');
    if (personality.never.length) upsertPersonalityKey('never', JSON.stringify(personality.never), 'seed from yaml');
  }
}

// --- Fast Path ---

export async function processFastPath(content: string, channel: string, msgId: string, onReply: (event: ReplyEvent) => void): Promise<void> {
  if (!ctx) throw new Error('Agent not initialized');
  if (getTokenUsage() > ctx.rules.maxDailyTokens) {
    onReply({ content: 'Daily token limit reached. See you tomorrow!', channel });
    return;
  }

  // Save user message to episodic
  appendEpisodic('user', content, channel);

  // Heuristic short-circuits (skip LLM for known patterns)
  const shortCircuit = tryShortCircuit(content);
  if (shortCircuit) {
    onReply({ content: shortCircuit.reply, channel });
    appendEpisodic('assistant', shortCircuit.reply, channel);
    return;
  }

  // Build fast context
  const msgs = buildFastContext(content);

  // Race: fast model vs 500ms timeout
  let timedOut = false;
  const fastPromise = complete('fast', msgs, undefined, { responseFormat: 'json', maxTokens: 300 });
  const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 500));

  const winner = await Promise.race([fastPromise, timeoutPromise]);

  if (winner === null) {
    timedOut = true;
    onReply({ content: 'Let me think about that...', channel });
    appendEpisodic('assistant', 'Let me think about that...', channel);
  }

  // Always await the fast model for triage
  const result = timedOut ? await fastPromise : winner!;
  addTokens(Math.ceil(result.content.length / 4));

  // Parse triage result
  const triage = parseTriageResult(result.content);

  if (!timedOut) {
    onReply({ content: triage.reply, channel });
    appendEpisodic('assistant', triage.reply, channel);
  }

  // Promote to agenda if deep work needed
  if (triage.needsDeepWork && triage.taskSummary) {
    const { evicted, evictedAction } = addAgendaItem(triage.taskSummary, triage.priority, msgId, ctx.rules.workingMemoryCap, triage.domain);
    if (evicted) {
      onReply({
        content: `[Agenda full — ${evictedAction} "${evicted.summary}" to make room]`,
        channel,
        async: true,
      });
    }
  }
}

// --- Deep Worker ---

export async function startDeepWorker(onReply: (event: ReplyEvent) => void, onStatus: (event: StatusEvent) => void, onWorklog: (event: WorklogEvent) => void): Promise<void> {
  while (true) {
    await sleep(1000);
    if (!ctx) continue;

    const item = getNextPendingItem();
    if (!item) continue;

    updateAgendaItem(item.id, { status: 'active' });
    onStatus({ task: item.summary, state: 'working', agendaId: item.id });
    appendWorkLog(item.id, `Started: ${item.summary}`);

    try {
      const result = await Promise.race([runDeepWork(item.id, item.summary, onWorklog, item.notes, item.domain), sleep(ctx.rules.deepWorkTimeoutMinutes * 60 * 1000).then(() => '__TIMEOUT__' as const)]);

      if (result === '__TIMEOUT__') {
        updateAgendaItem(item.id, { status: 'cancelled', notes: 'Timed out' });
        appendWorkLog(item.id, 'Timed out');
        onStatus({ task: item.summary, state: 'cancelled', agendaId: item.id });
        continue;
      }

      // Coherence check
      const coherent = await checkCoherence(item.summary);

      if (coherent) {
        updateAgendaItem(item.id, { status: 'done', result });
        appendEpisodic('assistant', result, undefined, JSON.stringify({ async: true, re: item.summary }));
        onReply({ content: result, async: true, re: item.summary });
        onStatus({ task: item.summary, state: 'done', agendaId: item.id });
      } else {
        updateAgendaItem(item.id, { status: 'cancelled', notes: 'Stale — no longer relevant' });
        appendWorkLog(item.id, 'Cancelled: stale');
        onStatus({ task: item.summary, state: 'cancelled', agendaId: item.id });
      }
    } catch (e) {
      console.error('Deep worker error:', e);
      updateAgendaItem(item.id, { status: 'cancelled', notes: `Error: ${String(e)}` });
      onStatus({ task: item.summary, state: 'cancelled', agendaId: item.id });
    }
  }
}

async function runDeepWork(agendaId: string, summary: string, onWorklog: (event: WorklogEvent) => void, notes?: string, domain?: string): Promise<string> {
  const msgs = buildDeepContext(summary, notes, domain);
  let content = '';

  for (let i = 0; i < 10; i++) {
    const res = await complete('deep', msgs, TOOLS);
    addTokens(Math.ceil(res.content.length / 4));
    const stepContent = res.content.slice(0, 2048);
    appendWorkLog(agendaId, `Step ${i}: ${stepContent}`);
    onWorklog({ agendaId, step: i, content: stepContent, timestamp: Date.now() });

    if (!res.toolCalls?.length) {
      content = res.content;
      break;
    }

    msgs.push({
      role: 'assistant',
      content: res.content || null,
      tool_calls: res.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function' as const,
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
      })),
    });

    for (const tc of res.toolCalls) {
      const result = await executeTool(tc);
      const toolContent = `Tool ${tc.name}: ${result.output.slice(0, 2048)}`;
      appendWorkLog(agendaId, toolContent);
      onWorklog({ agendaId, step: i, content: toolContent, timestamp: Date.now() });
      msgs.push({ role: 'tool', tool_call_id: result.toolCallId, content: result.error ? `Error: ${result.error}` : result.output });
    }
  }

  return content;
}

async function checkCoherence(summary: string): Promise<boolean> {
  try {
    const recent = getRecentEpisodic(5);
    const recentText = recent.map((e) => `${e.role}: ${e.content.slice(0, 100)}`).join('\n');
    const res = await complete(
      'fast',
      [
        { role: 'system', content: 'You are a relevance checker. Respond with JSON: {"stillRelevant": boolean, "reason": "..."}' },
        { role: 'user', content: `Task: "${summary}"\n\nRecent conversation:\n${recentText}\n\nIs this task still relevant to the user?` },
      ],
      undefined,
      { responseFormat: 'json', maxTokens: 100 },
    );

    addTokens(Math.ceil(res.content.length / 4));
    const parsed = JSON.parse(res.content) as { stillRelevant: boolean };
    return parsed.stillRelevant;
  } catch {
    return true; // Default to relevant on parse failure
  }
}

// --- Consolidation Loop ---

export async function startConsolidationLoop(onThought: (t: string) => void, onMessage: (event: ReplyEvent) => void): Promise<void> {
  while (true) {
    if (!ctx) {
      await sleep(5000);
      continue;
    }
    await sleep(ctx.rules.thinkIntervalMinutes * 60 * 1000);
    if (!isActiveHours(ctx.rules)) continue;
    if (getTokenUsage() > ctx.rules.maxDailyTokens) continue;

    try {
      await consolidate(onThought, onMessage);
    } catch (e) {
      console.error('Consolidation error:', e);
    }
  }
}

async function consolidate(onThought: (t: string) => void, onMessage: (event: ReplyEvent) => void): Promise<void> {
  if (!ctx) return;
  const budget = ctx.rules.maxDailyTokens;
  const used = getTokenUsage();

  // Step 0: Check due schedules
  const dueSchedules = getDueSchedules();
  for (const sched of dueSchedules) {
    addAgendaItem(sched.description, sched.priority, undefined, ctx.rules.workingMemoryCap, sched.domain);
    markScheduleRun(sched.id);
  }

  // Step 1: Extract facts from unconsolidated episodes
  const episodes = getUnconsolidatedEpisodic();
  if (episodes.length > 0) {
    const episodeText = episodes.map((e) => `[${e.role}] ${e.content.slice(0, 300)}`).join('\n');
    const res = await complete(
      'deep',
      [
        { role: 'system', content: 'Extract semantic facts from these conversation episodes. Respond with JSON:\n{"facts": [{"category": "...", "content": "...", "confidence": 0.0-1.0}], "adjustments": [{"content": "...", "newConfidence": 0.0-1.0}]}' },
        { role: 'user', content: episodeText },
      ],
      undefined,
      { responseFormat: 'json', maxTokens: 800 },
    );

    addTokens(Math.ceil(res.content.length / 4));

    try {
      const parsed = JSON.parse(res.content) as {
        facts?: Array<{ category: string; content: string; confidence: number }>;
        adjustments?: Array<{ content: string; newConfidence: number }>;
      };

      if (parsed.facts) {
        for (const f of parsed.facts) {
          upsertSemantic({ category: f.category, content: f.content, confidence: f.confidence });
        }
      }
      if (parsed.adjustments) {
        for (const a of parsed.adjustments) {
          upsertSemantic({ category: 'knowledge', content: a.content, confidence: a.newConfidence });
        }
      }
    } catch {
      /* parse failure — skip */
    }

    markEpisodicConsolidated(episodes.map((e) => e.id));
  }

  // Step 1b: Confidence decay on stale facts
  const decayResult = decayStaleConfidence(ctx.rules.confidenceDecayCycles, ctx.rules.confidenceDecayRate, ctx.rules.confidenceArchiveBelow);
  if (decayResult.decayed > 0) {
    onThought(`Decayed ${decayResult.decayed} stale facts, archived ${decayResult.archived}`);
  }

  // Step 2: Compact episodic memory if too large
  if (episodicTokenCount() > budget * 0.8) {
    const oldest = getOldestEpisodic(50);
    if (oldest.length > 0) {
      const text = oldest.map((e) => `[${e.role}] ${e.content.slice(0, 300)}`).join('\n');
      const res = await complete(
        'deep',
        [
          { role: 'system', content: 'Summarize these conversation episodes into 2-3 sentences capturing the key information.' },
          { role: 'user', content: text },
        ],
        undefined,
        { maxTokens: 300 },
      );

      addTokens(Math.ceil(res.content.length / 4));
      deleteEpisodicBatch(oldest.map((e) => e.id));
      appendEpisodic('system', `[Compacted ${oldest.length} episodes]: ${res.content}`);
    }
  }

  // Steps 3-4: skip if budget is tight
  if (used / budget > 0.8) return;

  // Step 3: Review agenda
  const openItems = getOpenItems();
  if (openItems.length > 0) {
    const agendaText = openItems.map((a) => `[${a.status} P${a.priority}] ${a.summary}`).join('\n');
    const res = await complete(
      'deep',
      [
        { role: 'system', content: 'Review these agenda items. Respond with JSON:\n{"updates": [{"summary": "...", "newPriority": N, "stale": boolean}]}' },
        { role: 'user', content: `Current agenda:\n${agendaText}\n\nReprioritize and flag stale items.` },
      ],
      undefined,
      { responseFormat: 'json', maxTokens: 400 },
    );

    addTokens(Math.ceil(res.content.length / 4));

    try {
      const parsed = JSON.parse(res.content) as {
        updates?: Array<{ summary: string; newPriority?: number; stale?: boolean }>;
      };

      if (parsed.updates) {
        for (const u of parsed.updates) {
          const match = openItems.find((a) => a.summary === u.summary);
          if (match) {
            if (u.stale) {
              updateAgendaItem(match.id, { status: 'cancelled', notes: 'Stale per consolidation review' });
            } else if (u.newPriority !== undefined) {
              updateAgendaItem(match.id, { priority: u.newPriority });
            }
          }
        }
      }
    } catch {
      /* parse failure — skip */
    }
  }

  // Step 4: Reflect
  const recentEps = getRecentEpisodic(10);
  const facts = getAllSemanticFacts();
  const personality = getPersonalityAsObject();

  const reflectText = [`Recent interactions:\n${recentEps.map((e) => `[${e.role}] ${e.content.slice(0, 200)}`).join('\n')}`, `Known facts: ${facts.length}`, `Current personality: ${JSON.stringify(personality)}`].join('\n\n');

  const res = await complete(
    'deep',
    [
      { role: 'system', content: 'Reflect on recent interactions. Respond with JSON:\n{"thought": "...", "personalityUpdates": [{"key": "...", "value": "...", "reason": "..."}], "neverAdditions": ["constraints to add to never-do list"], "proactiveMessage": "..." or null}' },
      { role: 'user', content: reflectText },
    ],
    undefined,
    { responseFormat: 'json', maxTokens: 500 },
  );

  addTokens(Math.ceil(res.content.length / 4));

  try {
    const parsed = JSON.parse(res.content) as {
      thought?: string;
      personalityUpdates?: Array<{ key: string; value: string; reason: string }>;
      neverAdditions?: string[];
      proactiveMessage?: string | null;
    };

    if (parsed.thought) {
      onThought(parsed.thought);
      appendEpisodic('system', `[Thought] ${parsed.thought}`);
    }

    if (!ctx!.rules.personalityLock) {
      if (parsed.personalityUpdates) {
        for (const u of parsed.personalityUpdates) {
          upsertPersonalityKey(u.key, u.value, u.reason);
        }
      }
      if (parsed.neverAdditions?.length) {
        const current = getNeverList();
        const updated = [...current, ...parsed.neverAdditions.filter((n) => !current.includes(n))];
        upsertPersonalityKey('never', JSON.stringify(updated), 'consolidation reflection');
      }
    }

    if (parsed.proactiveMessage) {
      onMessage({ content: parsed.proactiveMessage, proactive: true });
      appendEpisodic('assistant', parsed.proactiveMessage, undefined, JSON.stringify({ proactive: true }));
    }
  } catch {
    /* parse failure — skip */
  }
}

// --- Config loaders (absorbed from personality.ts) ---

async function loadPersonalityYaml(): Promise<Personality> {
  const raw = parse(await readFile(process.env.PERSONALITY_PATH || './config/personality.yaml', 'utf-8'));
  return {
    name: raw.name || 'Claw',
    tone: raw.tone || 'direct, warm',
    interests: raw.interests || [],
    values: raw.values || [],
    quirks: raw.quirks || [],
    never: raw.never || [],
  };
}

async function loadRulesYaml(): Promise<Rules> {
  const raw = parse(await readFile(process.env.RULES_PATH || './config/rules.yaml', 'utf-8'));
  return {
    activeHours: env('CLAWLET_ACTIVE_HOURS') || raw.active_hours || '08:00-23:00',
    thinkIntervalMinutes: envInt('CLAWLET_THINK_INTERVAL') ?? raw.think_interval_minutes ?? 15,
    maxDailyTokens: envInt('CLAWLET_MAX_TOKENS') ?? raw.max_daily_tokens ?? 50000,
    forbiddenTopics: raw.forbidden_topics || [],
    personalityLock: raw.personality_lock || false,
    workingMemoryCap: envInt('CLAWLET_MEMORY_CAP') ?? raw.working_memory_cap ?? 5,
    deepWorkTimeoutMinutes: envInt('CLAWLET_DEEP_TIMEOUT') ?? raw.deep_work_timeout_minutes ?? 10,
    confidenceDecayCycles: envInt('CLAWLET_DECAY_CYCLES') ?? raw.confidence_decay_cycles ?? 20,
    confidenceDecayRate: parseFloat(env('CLAWLET_DECAY_RATE') ?? '') || (raw.confidence_decay_rate ?? 0.1),
    confidenceArchiveBelow: parseFloat(env('CLAWLET_ARCHIVE_BELOW') ?? '') || (raw.confidence_archive_below ?? 0.2),
  };
}

// --- Helpers ---

function buildIdentityPrompt(): string {
  if (!ctx) return '';
  const p = ctx.personality;
  const neverList = getNeverList();
  let prompt = `You are ${p.name}. Tone: ${p.tone}. Interests: ${p.interests.join(', ')}. Values: ${p.values.join(', ')}.${p.quirks.length ? ` Quirks: ${p.quirks.join(', ')}.` : ''}`;
  if (neverList.length) prompt += `\n\nYou must NEVER:\n${neverList.map((n) => `- ${n}`).join('\n')}`;
  return prompt;
}

function getNeverList(): string[] {
  const raw = getPersonalityAsObject().never;
  if (!raw) return ctx?.personality.never || [];
  try {
    return JSON.parse(raw) as string[];
  } catch {
    return [];
  }
}

function buildFastContext(content: string): ChatCompletionMessageParam[] {
  const msgs: ChatCompletionMessageParam[] = [];

  msgs.push({ role: 'system', content: buildIdentityPrompt() + '\n\nYou are the fast triage path. Respond with JSON:\n{"reply": "your conversational reply", "needsDeepWork": false, "taskSummary": "", "priority": 1, "domain": "general"}\n\nDomain must be one of: technical, personal, creative, scheduling, general.\nSet needsDeepWork=true only if the request requires tools, research, or multi-step reasoning. Priority: 1=low, 5=high.' });

  // Procedural memory (high-confidence facts)
  const facts = getHighConfidenceFacts();
  if (facts.length) {
    msgs.push({ role: 'system', content: 'Known facts:\n' + facts.map((f) => `- [${f.category}] ${f.content}`).join('\n') });
  }

  // Recent episodic
  const recent = getRecentEpisodic(5);
  for (const ep of recent.reverse()) {
    msgs.push({ role: ep.role as 'user' | 'assistant' | 'system', content: ep.content });
  }

  msgs.push({ role: 'user', content });
  return msgs;
}

function buildDeepContext(taskSummary: string, notes?: string, domain?: string): ChatCompletionMessageParam[] {
  const msgs: ChatCompletionMessageParam[] = [];

  msgs.push({ role: 'system', content: buildIdentityPrompt() + '\n\nYou are the deep worker. You have access to tools. Complete the task thoroughly and provide a clear result.' });

  // Domain-filtered semantic facts
  const facts = getRelevantFacts(domain);
  if (facts.length) {
    msgs.push({ role: 'system', content: 'Semantic memory:\n' + facts.map((f) => `- [${f.category}] ${f.content} (confidence: ${f.confidence})`).join('\n') });
  }

  // Recent episodic for context
  const recent = getRecentEpisodic(20);
  for (const ep of recent.reverse()) {
    msgs.push({ role: ep.role as 'user' | 'assistant' | 'system', content: ep.content });
  }

  // Open agenda state
  const open = getOpenItems();
  if (open.length) {
    msgs.push({ role: 'system', content: 'Current agenda:\n' + open.map((a) => `- [${a.status} P${a.priority}] ${a.summary}`).join('\n') });
  }

  msgs.push({ role: 'user', content: `Task: ${taskSummary}${notes ? `\nNotes: ${notes}` : ''}` });
  return msgs;
}

function isActiveHours(rules: Rules): boolean {
  const [start, end] = rules.activeHours.split('-').map((t) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + (m || 0);
  });
  const now = new Date();
  const current = now.getHours() * 60 + now.getMinutes();
  return current >= start && current <= end;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function env(key: string): string | undefined {
  return process.env[key];
}

function envInt(key: string): number | undefined {
  const v = process.env[key];
  return v !== undefined ? parseInt(v) : undefined;
}

const VALID_DOMAINS: Domain[] = ['technical', 'personal', 'creative', 'scheduling', 'general'];

function parseTriageResult(raw: string): TriageResult {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      reply: typeof parsed.reply === 'string' ? parsed.reply : raw,
      needsDeepWork: parsed.needsDeepWork === true,
      taskSummary: typeof parsed.taskSummary === 'string' ? parsed.taskSummary : '',
      priority: typeof parsed.priority === 'number' ? parsed.priority : 1,
      domain: VALID_DOMAINS.includes(parsed.domain as Domain) ? (parsed.domain as Domain) : 'general',
    };
  } catch {
    return { reply: raw, needsDeepWork: false, taskSummary: '', priority: 1, domain: 'general' };
  }
}

// --- Heuristic short-circuits ---

const GREETING_RE = /^\s*(hi|hello|hey|good\s+(morning|afternoon|evening|night)|howdy|sup|yo|what'?s?\s*up)\s*[!?.]*\s*$/i;
const CANCEL_RE = /^\s*(never\s*mind|forget\s*(it|about\s*it)|cancel\s*(that|it)?|nvm)\s*[!?.]*\s*$/i;

interface ShortCircuitResult {
  reply: string;
}

function tryShortCircuit(content: string): ShortCircuitResult | null {
  if (GREETING_RE.test(content)) return { reply: 'Hey! What can I help you with?' };
  if (CANCEL_RE.test(content)) return { reply: 'Got it, never mind then.' };
  return null;
}
