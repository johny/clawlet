# LeanClaw

> A personal AI agent in a single Docker container. Thinks for itself. Remembers everything. Responds like a human. Fits in your head.

---

## What It Is

LeanClaw is a self-hosted AI assistant that runs 24/7 inside a Docker container. You talk to it through a web dashboard or any messaging channel. It talks to any LLM through OpenRouter. Between conversations, it reflects on what it knows, updates its own personality, and manages its own memory — without being asked.

What makes LeanClaw different from every other bot: **it separates conversation from cognition.** When you ask it to do something, it responds instantly — "On it, let me dig into that" — then reasons, plans, and works in the background. Results arrive when they're ready. The chat stays clean. Just like talking to a competent human.

Three commands to start:

```bash
cp .env.example .env        # paste your OpenRouter key
docker compose up -d         # done
open http://localhost:3000   # talk to your bot
```

---

## Why

Every AI assistant in the ecosystem — from 400-line bash scripts to 430,000-line platforms — shares the same flaw: **the conversation and the cognition are fused into one serial pipeline.** Receive message → call LLM → wait → respond. The user's chat blocks while the bot thinks. This creates the worst behaviors in modern AI assistants: the bot vomits a plan before understanding the problem, complex tasks freeze the conversation, there's no concept of "let me think about that," and there's no background processing.

Humans don't work this way. When you ask a colleague to research something, they say "sure, I'll look into it" and get back to you later. The conversation continues. The work happens in parallel.

LeanClaw is the first small agent built around this insight. Its architecture is modeled on how brains actually manage cognition — not as a gimmick, but because the brain solved these exact problems millions of years ago: filter input, respond fast, think deep in the background, consolidate learning during downtime.

---

## The Cognitive Architecture

The architecture maps six brain primitives to system components. Each one earns its place. Nothing is decorative.

```
                    ┌─────────────────────────┐
                    │  IDENTITY               │
                    │  personality + rules     │
                    │  "who I am, what I do"   │
                    └────────────┬─────────────┘
                                 │ constrains all output
                                 ▼
 sensory input          ┌───────────────────┐
 (user message) ──────► │  ATTENTION FILTER  │
                        │  fast path triage  │
                        │  "does this need   │
                        │   deep thought?"   │
                        └───┬───────────┬────┘
                   no       │           │  yes
                   ▼        │           ▼
              reflexive     │    ┌──────────────┐
              response      │    │ WORKING      │
              (habits +     │    │ MEMORY       │
              fast model)   │    │ agenda       │
                            │    │ ≤ 5 items    │
                            │    └──────┬───────┘
                            │           │
                            │           ▼
                            │    ┌──────────────┐
                            │    │ SUBCONSCIOUS  │
                            │    │ deep worker   │
                            │    │ results       │
                            │    │ "surface"     │
                            │    └──────┬───────┘
                            │           │
                            ▼           ▼
                    ┌───────────────────────────┐
                    │  MEMORY                    │
                    │                            │
                    │  episodic: conversations   │ ◄── what happened
                    │  semantic: facts           │ ◄── what I know
                    │  procedural: habits        │ ◄── auto-behaviors
                    └────────────┬──────────────┘
                                 │
                          during idle periods
                                 │
                                 ▼
                    ┌───────────────────────────┐
                    │  CONSOLIDATION            │
                    │  autonomy / reflection     │
                    │                            │
                    │  episodic → semantic       │ extract durable facts
                    │  compact old episodes      │ forget raw details
                    │  review working memory     │ reprioritize agenda
                    │  update identity           │ personality evolves
                    └───────────────────────────┘
```

### 1. Attention Filter (fast path)

The brain's reticular activating system decides what reaches conscious processing and what's handled reflexively. Most sensory input never reaches your prefrontal cortex.

The fast path does the same thing. Every incoming message hits a cheap, fast model (~500ms) that does three things: classifies the intent, generates an immediate natural reply, and decides whether deep cognition is needed. Most messages — greetings, simple questions, acknowledgments — are handled entirely here. The conversation never blocks.

The attention filter is also where **procedural memory** (habits) operates. High-confidence facts about the user are injected into the triage prompt: "User hates small talk," "User prefers bullet points," "User is a morning person." These shape reflexive responses without requiring deep processing — the same way you instinctively grab your keys before leaving the house, without deliberating.

```typescript
async function fastPath(msg: UserMessage): Promise<void> {
  const habits = await memory.getHighConfidenceFacts();  // procedural memory
  const recent = await memory.getRecentEpisodic(5);      // short-term context

  const triage = await llm.fast({
    system: buildTriagePrompt(identity, habits, recent),
    user: msg.content,
    maxTokens: 300,
    responseFormat: "json",
  });

  const { reply, needsDeepWork, taskSummary, priority } = triage;

  // Always respond immediately
  broadcast("reply", reply);
  await memory.appendEpisodic("user", msg.content);
  await memory.appendEpisodic("assistant", reply);

  // Promote to working memory if deep work needed
  if (needsDeepWork) {
    await agenda.add({ summary: taskSummary, priority, originMsg: msg.id });
  }
}
```

**Heuristic short-circuits.** Before even calling the fast model, pattern-match known intents: greetings (regex), "remind me X" (keyword), cancellations ("never mind," "forget it"). These save an API call. The fast model becomes a fallback for ambiguous input — just like how your brainstem handles a hot stove before your cortex even knows what happened.

### 2. Working Memory (agenda)

The prefrontal cortex holds ~4 items in active manipulation. Not storage — active manipulation. It's the scratchpad where you juggle the things you're currently working on.

The agenda table is working memory. It has a **hard cap** (default: 5 active items). When it's full and a new task arrives, the bot must triage: complete something, deprioritize something, or negotiate with the user.

```sql
CREATE TABLE agenda (
  id TEXT PRIMARY KEY,
  summary TEXT NOT NULL,
  status TEXT DEFAULT 'pending',    -- pending | active | blocked | done | cancelled
  priority REAL DEFAULT 0.5,        -- 0.0 to 1.0, limbic weighting
  parent_id TEXT,                   -- task decomposition
  origin_msg TEXT,                  -- what triggered this
  notes TEXT,                       -- bot's scratchpad for this item
  result TEXT,                      -- final output
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

When working memory overflows:

```
User:  Can you also look into the best soil mix for succulents?
Lean:  I'm juggling a few things right now — I've got the ARM deploy
       research, the herb recommendations, and your weekend plans
       queued up. Want me to swap one out, or should this wait?
```

This is better UX than silently queueing 20 tasks and doing none of them well.

### 3. Subconscious Processing (deep worker)

You're consciously chatting with someone while your subconscious grinds on a problem in the background. Then the answer "surfaces" — you suddenly have the insight. This isn't a metaphor. The deep path is functionally identical.

The deep worker is a loop that processes agenda items using the full model, with unbounded time and full context. Results "surface" into the conversation via WebSocket when ready.

```typescript
async function deepWorkerLoop() {
  while (true) {
    const task = await agenda.nextPending();
    if (!task) { await sleep(1000); continue; }

    await agenda.update(task.id, { status: "active" });
    broadcast("status", { task: task.summary, state: "working" });

    const result = await llm.deep({
      system: buildDeepPrompt(identity, task),
      context: await memory.buildDeepContext(task),
    });

    // Coherence check: is the result still relevant?
    if (await isStillRelevant(task)) {
      broadcast("reply", { content: result, async: true, re: task.summary });
      await memory.appendEpisodic("assistant", result, { deepWork: true });
      await agenda.update(task.id, { status: "done", result });
    } else {
      await agenda.update(task.id, { status: "cancelled", notes: "context shifted" });
    }
  }
}
```

**Coherence checking** — before delivering results, the worker checks whether the user has cancelled, the conversation has shifted, or the task is stale. This prevents the annoying pattern where a bot delivers a detailed answer to a question you stopped caring about 10 minutes ago. The check itself is a fast-model call: cheap, quick, prevents waste.

**Work log** — the bot's reasoning traces (intermediate steps, false starts, tool calls) go into `work_log`, visible from the dashboard but never polluting the conversation.

```sql
CREATE TABLE work_log (
  id TEXT PRIMARY KEY,
  agenda_id TEXT NOT NULL,
  step INTEGER,
  content TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  FOREIGN KEY (agenda_id) REFERENCES agenda(id)
);
```

### 4. Memory (three types)

The brain doesn't have "a memory." It has several memory systems optimized for different retrieval patterns. LeanClaw uses three.

**Episodic memory** — what happened. Timestamped events in sequence. "User asked about ARM deploys at 2:30." "I recommended basil and mint at 3:15." This is the conversation log plus context about what the bot was doing (reflections, deep work completions).

```sql
CREATE TABLE episodic (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,           -- user | assistant | system
  content TEXT NOT NULL,
  channel TEXT,
  metadata TEXT,                -- JSON: { deepWork: true, originTask: "..." }
  timestamp INTEGER NOT NULL
);
```

**Semantic memory** — what I know. Extracted facts without temporal anchoring. "User is interested in gardening." "User's timezone is UTC+1." "User prefers concise answers." These are durable — they survive compaction.

```sql
CREATE TABLE semantic (
  id TEXT PRIMARY KEY,
  category TEXT,                -- preference | habit | relationship | knowledge
  content TEXT NOT NULL,
  confidence REAL DEFAULT 0.5,  -- 0.0 to 1.0, increases with reinforcement
  source_episode TEXT,          -- which conversation this was extracted from
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

**Procedural memory** — habits. Not a separate store — it's semantic memory with high confidence (≥ 0.8) that gets injected into the fast path's triage prompt. "User hates small talk" (confidence 0.95) → the attention filter skips pleasantries automatically. "User prefers morning check-ins" (confidence 0.85) → the autonomy loop adjusts its timing. Procedural memory is semantic memory that has been reinforced enough to become automatic.

**Context building** — when the deep path needs full context, it assembles:
1. Identity (personality + rules)
2. Relevant semantic facts (retrieved by category/relevance)
3. Recent episodic history (last N turns, or since last compaction)
4. Current agenda state (what am I working on)
5. The specific task or prompt

```typescript
async function buildDeepContext(task: AgendaItem): Promise<Message[]> {
  const semanticFacts = await memory.getRelevantFacts(task.summary);
  const recentEpisodes = await memory.getRecentEpisodic(20);
  const agendaState = await agenda.getOpen();

  return [
    { role: "system", content: buildIdentityPrompt(identity) },
    { role: "system", content: `What I know about the user:\n${formatFacts(semanticFacts)}` },
    { role: "system", content: `My current agenda:\n${formatAgenda(agendaState)}` },
    ...recentEpisodes,
    { role: "user", content: `Task: ${task.summary}\n${task.notes ?? ""}` },
  ];
}
```

### 5. Consolidation (sleep cycle)

During sleep, the brain replays episodic memories and selectively transfers important patterns into semantic storage. Unimportant details decay. This is how you go from "I remember the exact conversation" to "I know that person likes jazz" — the episode fades, the fact endures.

The autonomy loop is the sleep cycle. It runs every N minutes during active hours, performing four operations:

```typescript
async function consolidate(bot: LeanClaw) {
  // 1. EXTRACT: episodic → semantic
  //    Review recent conversations. What durable facts can be extracted?
  //    What should be remembered? What can be forgotten?
  const extraction = await llm.deep({
    system: `Review recent conversations. Extract durable facts about the user
             into categories: preference, habit, relationship, knowledge.
             For each fact, state your confidence (0.0-1.0).
             Also note if any existing facts should have their confidence adjusted.`,
    context: await memory.getUnconsolidatedEpisodes(),
  });
  await memory.applySemanticsUpdate(extraction);

  // 2. COMPACT: decay old episodes
  //    Summarize and discard raw conversation history beyond the token window.
  //    The summaries become episodic entries with type "compaction".
  if (await memory.episodicTokenCount() > TOKEN_WINDOW * 0.8) {
    const summary = await llm.deep({
      system: "Summarize these older conversations into a concise narrative. " +
              "Preserve anything not already captured in semantic memory.",
      context: await memory.getOldestEpisodes(50),
    });
    await memory.compact(summary);
  }

  // 3. REVIEW AGENDA: reprioritize working memory
  //    Notice stale tasks, decompose complex items, surface completed work.
  const openItems = await agenda.getOpen();
  if (openItems.length > 0) {
    const review = await llm.deep({
      system: `Review your working memory (agenda). Reprioritize if needed.
               Flag anything that's been pending too long.
               If any completed work hasn't been surfaced to the user, note it.
               If any item should be broken into subtasks, specify them.`,
      context: formatAgenda(openItems),
    });
    await agenda.applyReview(review);
  }

  // 4. REFLECT: update identity
  //    Has anything changed about who I am or how I should behave?
  const reflection = await llm.deep({
    system: `Reflect on your recent interactions and current state.
             Has anything changed about your personality or approach?
             Is there anything you should proactively tell your user?`,
    context: await memory.getRecentEpisodic(10),
  });

  if (reflection.personalityUpdates) {
    await personality.apply(reflection.personalityUpdates);
  }
  if (reflection.userMessage) {
    broadcast("reply", { content: reflection.userMessage, proactive: true });
  }

  broadcast("thought", reflection.thought);
  await memory.markConsolidated();
}
```

The four consolidation operations — extract, compact, review agenda, reflect — are ordered by importance. If the token budget is tight, the system can skip reflection (step 4) but should always extract and compact (steps 1-2). Memory hygiene is more important than personality evolution.

### 6. Identity

A YAML seed file that the agent evolves through consolidation. Not the Freudian ego — just a persistent self-model that constrains behavior across every interaction.

```yaml
# personality.yaml
name: "Lean"
tone: "direct, warm, occasionally dry"
values: ["honesty", "brevity", "respecting boundaries"]
quirks: []
```

```sql
CREATE TABLE personality (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER,
  reason TEXT               -- why this changed, traceable
);
```

Rules:
- Updates happen only during consolidation (step 4)
- Every change is logged with a reason
- Visible and revertable from the dashboard
- Lockable via `personality_lock: true` in `rules.yaml`

Identity constrains every output in the system — both fast and deep paths include the personality in their system prompts. The bot has continuity of character across conversations because its identity persists independently of any single interaction.

---

## The Two Models

OpenRouter via the OpenAI SDK. One dependency, every model. Two tiers.

```typescript
import OpenAI from "openai";

const router = new OpenAI({
  baseURL: process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

// FAST: triage, acknowledgments, coherence checks, habit-driven responses
// Optimized for latency. Cheap. Good enough for classification + short replies.
const FAST_MODEL = process.env.LEANCLAW_FAST_MODEL ?? "meta-llama/llama-3.1-8b-instruct";

// DEEP: reasoning, research, analysis, creative work, consolidation
// Optimized for quality. Unbounded time.
const DEEP_MODEL = process.env.LEANCLAW_MODEL ?? "anthropic/claude-sonnet-4";
```

Swap models by changing env vars. Point at a local vLLM server for zero API cost. Run the fast model locally on a tiny LLM for sub-100ms triage, deep model on cloud. Or both local. The architecture doesn't care.

---

## Message Queue

TinyClaw's file-based queue. Messages are JSON files moved atomically between directories.

```
data/queue/
├── incoming/       # new messages land here
├── processing/     # one file at a time moves here
└── outgoing/       # responses ready for delivery
```

```typescript
interface QueueMessage {
  id: string;                              // ulid
  channel: "dashboard" | "webhook" | string;
  from: string;
  content: string;
  timestamp: number;
  replyTo?: string;
}
```

The processor polls `incoming/`, moves one file to `processing/`, runs the fast path, writes the immediate response to `outgoing/`, deletes the processed file. If the fast path promotes to deep work, it goes into the agenda (SQLite, durable, queryable) — not the file queue.

Adding a channel = writing JSON files to `incoming/` and reading from `outgoing/`. ~100 lines per adapter.

---

## How It Feels

### Simple message (reflexive)

```
User:  Hey, what's up?
       │
       ├──► attention filter → no deep work needed
       ├──► habits: "user prefers casual tone"
       └──► reply in < 500ms: "Hey! Been thinking about that gardening
            thing you mentioned. How'd it go?"
```

### Complex request (fast + deep)

```
User:  Can you figure out why deploy scripts fail on ARM?
       │
       ├──► attention filter → needs deep work
       ├──► immediate reply: "On it — I'll dig into that."
       ├──► agenda.add("Research ARM deploy failures", priority: 0.7)
       │
       │    [conversation continues, user keeps chatting]
       │
       └──► deep worker picks up task
            ├──► full reasoning with context → work_log
            ├──► coherence check: still relevant?
            └──► result surfaces: "Re: ARM deploys — here's what I found..."
```

### Working memory full

```
User:  Can you also look into soil mixes for succulents?
       │
       ├──► attention filter → needs deep work
       ├──► agenda: 5/5 items active
       └──► reply: "I'm juggling a few things — ARM deploy research,
            herb recommendations, and your weekend plans. Want me
            to swap one out, or should succulents wait?"
```

### Consolidation surfaces insight

```
[Autonomy tick — no user message, 45 min since last chat]
       │
       ├──► extract: "User has asked about gardening 3 times this week"
       │    → semantic: { category: "interest", content: "gardening",
       │                  confidence: 0.85 }
       ├──► compact: summarize yesterday's conversation, discard raw
       ├──► review agenda: herbs research done but not delivered
       └──► surface: "I finished the herb research from earlier —
            want me to share what I found?"
```

---

## Dashboard

One HTML file. Express serves it. WebSocket pushes live updates.

```
┌──────────────────────────────────────────────────────┐
│  🦞 LeanClaw                              ● Online  │
├──────────────────────────────────────────────────────┤
│  Status: Working on "ARM deploy issue"...            │
│  Last thought: "User seems increasingly interested   │
│  in gardening — now a high-confidence interest."     │
│                                                      │
│  ─── Working Memory ───                              │
│  🔵 ARM deploy issue             active (3 min)      │
│  ⚪ Herb recommendations         pending              │
│  ✅ Vet reminder                  done                │
│  ▁▁ 2 of 5 slots free                               │
│                                                      │
│  ─── Activity ───                                    │
│  14:32  🧠 Consolidation (extracted 2 facts)         │
│  14:30  🔧 Deep: ARM deploy research                 │
│  14:28  ⚡ Fast: acknowledged ARM question            │
│  14:15  💬 Chat (3 turns)                            │
├──────────────────────────────────────────────────────┤
│  ┌──────────────────────────────────────────── Send ┐│
│  │ Type a message...                                ││
│  └──────────────────────────────────────────────────┘│
│  [Identity] [Memory] [Working Memory] [Thinking]     │
└──────────────────────────────────────────────────────┘
```

Tabs:
- **Identity** — personality state + evolution history
- **Memory** — semantic facts + episodic log
- **Working Memory** — agenda with status, priority, capacity
- **Thinking** — work_log traces (the bot's scratchpad, never in chat)

---

## User Rules

```yaml
# rules.yaml
active_hours: "08:00-23:00"
think_interval_minutes: 15
max_daily_tokens: 50000
working_memory_cap: 5              # max concurrent agenda items
deep_work_timeout_minutes: 10
personality_lock: false
forbidden_topics: []
```

Token budget enforced across both model tiers. Working memory cap enforced at the agenda level. The user sets boundaries. The bot respects them.

---

## File Structure

```
leanclaw/
├── Dockerfile
├── docker-compose.yaml
├── .env.example
├── package.json
├── tsconfig.json
├── src/
│   ├── agent.ts           # fast path + deep worker + consolidation  (~500 lines)
│   ├── memory.ts          # SQLite: episodic, semantic, compaction   (~200 lines)
│   ├── agenda.ts          # working memory: CRUD, cap, priority      (~100 lines)
│   ├── queue.ts           # file-based message queue                 (~80 lines)
│   ├── server.ts          # Express + WebSocket + dashboard          (~120 lines)
│   ├── llm.ts             # OpenRouter client, dual-tier             (~60 lines)
│   └── types.ts           # shared interfaces                        (~60 lines)
├── config/
│   ├── rules.yaml
│   └── personality.yaml
├── dashboard/
│   └── index.html         # single-file UI
└── data/                  # Docker volume
    ├── leanclaw.db        # SQLite (all tables)
    └── queue/
        ├── incoming/
        ├── processing/
        └── outgoing/
```

**~1,120 lines of TypeScript. 1 HTML file. 1 Dockerfile.**

---

## Lifecycle

```
docker compose up
       │
       ▼
  Load personality.yaml + rules.yaml
       │
       ▼
  Open/create SQLite (6 tables) + queue dirs
       │
       ▼
  Start Express (dashboard + WebSocket)
       │
       ├─────────────────────┬───────────────────────┐
       ▼                     ▼                       ▼
  Queue Processor       Deep Worker            Consolidation Loop
  (poll incoming/)      (poll agenda)          (every N min)
       │                     │                       │
       ▼                     │                  ┌────┴────┐
  fastPath()                 │               extract  compact
  ├── reflexive reply        │               review   reflect
  └── agenda.add() ──────►   │                  └────┬────┘
                             ▼                       │
                         llm.deep()  ◄───────────────┘
                             │
                             ▼
                  coherenceCheck() → deliver or discard
                             │
                             ▼
                  Persist + broadcast via WebSocket
```

Three concurrent loops, one Node.js process. All deep cognition flows through `llm.deep()`. The fast path is the only separate code path — intentionally minimal.

---

## Running

```dockerfile
FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --production
COPY . .
RUN npm run build
VOLUME /app/data
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

```yaml
services:
  leanclaw:
    build: .
    ports: ["3000:3000"]
    volumes: [leanclaw-data:/app/data]
    env_file: .env
    restart: unless-stopped
volumes:
  leanclaw-data:
```

```dotenv
# .env.example
OPENROUTER_API_KEY=sk-or-...
LEANCLAW_MODEL=anthropic/claude-sonnet-4
LEANCLAW_FAST_MODEL=meta-llama/llama-3.1-8b-instruct
# OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
# DASHBOARD_PASSWORD=
```

---

## Extending

**Add a channel.** Write an adapter that reads/writes JSON to the queue directories. Telegram via grammY, WhatsApp via Baileys, Discord via discord.js. ~100 lines each.

**Scheduled tasks.** Add a `schedules` table. Check it at the start of each consolidation cycle. Due tasks enter the agenda as pending items. Same deep worker, same code path.

**Local models.** Set `OPENROUTER_BASE_URL=http://localhost:8000/v1`. Run a tiny model locally for the fast path (Phi-3-mini, sub-100ms) and a bigger model for deep work.

**Custom triage rules.** Add regex/keyword patterns to short-circuit the fast model for known intents. Reduces API calls. The fast model becomes a fallback.

---

## Security

- **Container isolation** at the Docker layer, not application level.
- **Dashboard auth** via `DASHBOARD_PASSWORD` env var.
- **API key isolation** — only in `.env`, never exposed to client or stored in DB.
- **Token budget** enforced in SQLite across both model tiers.
- **Deep work timeout** prevents runaway costs from a single task.
- **Work log isolation** — reasoning traces never leak into the conversation stream.
- **Data sovereignty** — everything in your Docker volume.

---

## Complexity Budget

Hard limits. If a feature breaks these, it goes in a fork.

| Metric | Limit |
|--------|-------|
| Source files | ≤ 9 |
| Lines of TypeScript | ≤ 1,200 |
| npm dependencies | ≤ 10 |
| Config files | 2 (.env + rules.yaml) |
| SQLite tables | 6 |
| Read entire codebase | < 20 min |
| Time to running bot | < 5 min |
| Dockerfiles | 1 |

---

## Implementation Roadmap

| Phase | Deliverable | Hours |
|-------|-------------|-------|
| 1. Skeleton | Express, WebSocket, dashboard shell, `.env` loading | ~2 |
| 2. Queue | File-based queue, processor loop | ~2 |
| 3. LLM | OpenRouter dual-tier client (fast + deep) | ~2 |
| 4. Fast Path | Triage prompt, intent classification, heuristic short-circuits, immediate response | ~3 |
| 5. Memory | Episodic + semantic tables, context builder | ~3 |
| 6. Working Memory | Agenda table, capacity cap, priority management | ~2 |
| 7. Deep Path | Deep worker loop, work_log, coherence check, async delivery | ~3 |
| 8. Consolidation | Episodic→semantic extraction, compaction, agenda review, reflection | ~3 |
| 9. Identity | YAML seed, self-update during consolidation, dashboard tab | ~1 |
| 10. Docker | Dockerfile, compose, volumes, health check | ~1 |
| 11. Polish | Dashboard UI, activity feed, error handling, rate limiting | ~3 |

**~25 hours to v1.**

---

## Lineage

LeanClaw synthesizes ideas from across the self-hosted AI assistant ecosystem. Key debts:

- **TinyClaw** (241★, ~400 LOC): file-based message queue, heartbeat concept → our consolidation loop
- **NanoClaw** (6.9k★, ~1.5k LOC): SQLite for state, container isolation, "readable in one sitting" philosophy
- **MicroClaw** (34★, ~5k LOC): durable sessions, scheduler-reuses-agent-loop, context compaction
- **PicoClaw** (1.3k★, ~2k LOC): multi-provider via OpenRouter, zero local footprint
- **memU** (6.9k★): structured memory philosophy, proactive intelligence
- **Mini-Claw** (33★, ~1k LOC): JSONL logging, rate limiting

What's new to LeanClaw: dual-loop conversation/cognition split, agenda as working memory, episodic→semantic consolidation pipeline, procedural habits in the fast path, capacity-constrained working memory. These ideas come from neuroscience, not from the ecosystem — because the ecosystem hasn't solved the single-loop problem yet.

---

*LeanClaw is small on purpose. The best agent is the one you actually understand — and the one that doesn't make you wait.*
