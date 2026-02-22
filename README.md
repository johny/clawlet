# Clawlet

A self-hosted AI assistant that thinks for itself. ~1,500 lines of TypeScript. One Docker container.

**[Full Spec →](./docs/SPEC.md)**

## What It Does

Clawlet runs 24/7 and operates on a dual-loop cognitive architecture:

- **Fast path** — Instant replies to chat messages via a cheap LLM. Greetings and cancellations are short-circuited without any LLM call. Complex requests get promoted to the deep worker.
- **Deep worker** — Async task processing with 7 tools (file I/O, bash, web fetch, search). Streams live reasoning to the dashboard. Domain-aware context assembly pulls only relevant facts.
- **Consolidation** — Runs every N minutes. Fires due scheduled tasks, extracts semantic facts, decays stale knowledge, compacts episodic memory, reflects on personality evolution.

All state lives in SQLite + a file-based message queue you can inspect with `ls` and `cat`.

## Prerequisites

- **Node.js 20+** (22 recommended) or **Docker**
- An **[OpenRouter](https://openrouter.ai/) API key**

## Quick Start

### Option 1: Docker (recommended)

```bash
git clone https://github.com/your-org/clawlet.git
cd clawlet
cp .env.example .env
# Edit .env — set your OPENROUTER_API_KEY
docker compose up -d
open http://localhost:3000
```

The container persists data in a Docker volume (`clawlet-data`). Config is mounted read-only from `./config/`.

To stop:

```bash
docker compose down        # Stop (data preserved)
docker compose down -v     # Stop and delete data
```

To rebuild after code changes:

```bash
docker compose up -d --build
```

### Option 2: Local Development

```bash
git clone https://github.com/your-org/clawlet.git
cd clawlet
cp .env.example .env
# Edit .env — set your OPENROUTER_API_KEY
npm install
npm run dev                # Start with hot reload (tsx watch)
open http://localhost:3000
```

Data is stored in `./data/` (SQLite DB, message queue, JSONL logs).

## Configuration

### Environment (`.env`)

Copy `.env.example` and fill in your values:

```bash
# Required
OPENROUTER_API_KEY=sk-or-...

# LLM models (defaults shown)
CLAWLET_MODEL=anthropic/claude-sonnet-4       # Deep model — reasoning, tools, consolidation
CLAWLET_FAST_MODEL=meta-llama/llama-3.1-8b-instruct  # Fast model — triage, coherence checks

# Server
PORT=3000

# Data paths (defaults shown)
DB_PATH=./data/clawlet.db
QUEUE_DIR=./data/queue
PERSONALITY_PATH=./config/personality.yaml
RULES_PATH=./config/rules.yaml
```

### Rules (`config/rules.yaml`)

Controls operational behavior. Every field can be overridden by env var.

```yaml
active_hours: "08:00-23:00"            # When consolidation runs (env: CLAWLET_ACTIVE_HOURS)
think_interval_minutes: 15             # Consolidation frequency (env: CLAWLET_THINK_INTERVAL)
max_daily_tokens: 50000                # Daily token budget (env: CLAWLET_MAX_TOKENS)
working_memory_cap: 5                  # Max concurrent agenda items (env: CLAWLET_MEMORY_CAP)
deep_work_timeout_minutes: 10          # Max time per deep task (env: CLAWLET_DEEP_TIMEOUT)
personality_lock: false                # Prevent personality evolution
forbidden_topics: []                   # Topics the bot must refuse

# Confidence decay — stale facts lose confidence over time
confidence_decay_cycles: 20            # Cycles before a fact is considered stale
confidence_decay_rate: 0.1             # Confidence subtracted per decay
confidence_archive_below: 0.2          # Threshold below which facts are archived
```

### Personality (`config/personality.yaml`)

Defines who the bot is. Evolves through consolidation unless `personality_lock: true`.

```yaml
name: "Claw"
tone: "direct, warm, occasionally dry"
interests:
  - "helping the user"
  - "learning new things"
values:
  - "honesty"
  - "brevity"
  - "respecting boundaries"
never:
  - "corporate jargon or marketing speak"
  - "unsolicited life advice"
  - "apologizing when not at fault"
  - "emoji in serious context"
quirks: []
```

The `never` list is injected into every LLM prompt and can evolve through consolidation reflection.

## Dashboard

Open `http://localhost:3000` to access the single-page Alpine.js dashboard. Five tabs:

| Tab | What it shows |
|-----|--------------|
| **Chat** | Send messages, see replies in real-time via WebSocket |
| **Agenda** | Active tasks with priority, status, and domain badges |
| **Memory** | Semantic facts with confidence scores and decay indicators |
| **Thinking** | Live-streaming work log from the deep worker — step-by-step reasoning |
| **Schedules** | Create schedules via natural language, toggle/delete existing ones |

## API Reference

All endpoints are served on the configured `PORT` (default 3000).

### Chat

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/chat` | Send a message. Body: `{"message": "...", "channel": "dashboard"}`. Returns `{"messageId": "..."}`. Non-blocking — reply comes via WebSocket. |

### Read State

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/stats` | Token usage, queue depths, memory counts |
| `GET` | `/api/memory` | All semantic facts with confidence scores |
| `GET` | `/api/personality` | Current personality table |
| `GET` | `/api/agenda` | All agenda items |
| `GET` | `/api/worklog/:id` | Work log entries for a specific agenda item |

### Schedules

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/schedules` | List all schedules |
| `POST` | `/api/schedules` | Create schedule. Body: `{"description": "...", "cron_expression": "0 9 * * *", "domain": "technical", "priority": 3}` |
| `PUT` | `/api/schedules/:id` | Update schedule fields |
| `DELETE` | `/api/schedules/:id` | Delete a schedule |
| `PATCH` | `/api/schedules/:id/toggle` | Toggle enabled/disabled |
| `POST` | `/api/schedules/parse` | Parse natural language to cron. Body: `{"text": "every weekday at 9am"}`. Returns `{"description": "...", "cron_expression": "...", "domain": "...", "priority": ...}` |

### WebSocket

Connect to `ws://localhost:3000`. Events pushed to clients:

| Event | Payload | When |
|-------|---------|------|
| `snapshot` | `{agenda, schedules}` | On connect |
| `reply` | `{channel, content, messageId}` | Bot replies to a message |
| `status` | `{status, summary, agendaId}` | Deep worker status changes |
| `thought` | `string` | Consolidation thoughts |
| `worklog` | `{agendaId, step, content, timestamp}` | Each deep worker reasoning step |

## Architecture

```
┌───────────────────────────────────────────────────────────┐
│  Docker Container                                         │
│                                                           │
│  ┌─────────────┐  ┌──────────────┐  ┌─────────────────┐  │
│  │ Queue       │  │ Deep Worker  │  │ Consolidation   │  │
│  │ Processor   │  │ (tools,      │  │ (facts, decay,  │  │
│  │ (100ms poll)│  │  1s poll)    │  │  schedules)     │  │
│  └──────┬──────┘  └──────┬───────┘  └────────┬────────┘  │
│         │                │                    │           │
│         ▼                ▼                    ▼           │
│  ┌──────────────────────────────────────────────────┐    │
│  │  SQLite (episodic, semantic, personality,         │    │
│  │          agenda, work_log, meta, schedules)       │    │
│  └──────────────────────────────────────────────────┘    │
│                          │                                │
│  ┌──────────┐    ┌───────▼──────┐    ┌────────────────┐  │
│  │ File     │    │ JSONL Safety │    │ OpenRouter     │  │
│  │ Queue    │    │ Log (monthly)│    │ (fast + deep)  │  │
│  └──────────┘    └──────────────┘    └────────────────┘  │
│                                                           │
│  ┌────────────────────────────────────────────────────┐   │
│  │  Dashboard (Alpine.js, WebSocket, single HTML)     │   │
│  └────────────────────────────────────────────────────┘   │
└───────────────────────────────────────────────────────────┘
```

### Source Files

```
src/
├── agent.ts      Core loops: fast path, deep worker, consolidation
├── memory.ts     SQLite store, JSONL log, domain filtering, decay
├── schedule.ts   Cron-based scheduled tasks
├── agenda.ts     Working memory with priority + domain
├── queue.ts      File-based message queue
├── server.ts     Express + WebSocket + schedule API
├── llm.ts        Dual-tier OpenRouter client
├── tools.ts      7 tools for the deep worker
├── types.ts      Shared TypeScript interfaces
└── index.ts      Entry point
```

### Domain Routing

Every message is classified into one of 5 domains: `technical`, `personal`, `creative`, `scheduling`, `general`. The deep worker assembles context by pulling only domain-relevant semantic facts, reducing noise and token usage.

### Heuristic Short-Circuits

Simple greetings ("hi", "hello", "good morning") and cancellations ("never mind", "nvm", "cancel that") are detected by regex and replied to instantly without any LLM call.

### Scheduled Tasks

Schedules use standard 5-field cron syntax. You can create them through chat ("remind me to check logs every day at 9am") or the dashboard. At each consolidation cycle, due schedules are fired as agenda items and processed by the deep worker.

### JSONL Safety Log

Every episodic memory write and compaction is appended to `data/episodic-YYYY-MM.jsonl`. Monthly rotation keeps file sizes manageable. This is an append-only audit trail — even if SQLite rows are compacted away, the JSONL log preserves the full history.

## Development

```bash
npm install              # Install dependencies
npm run dev              # Hot reload (tsx watch)
npm run build            # TypeScript → dist/
npm start                # Production (from dist/)
npm run typecheck        # Type check only
npm run lint             # ESLint
npm run lint:fix         # Auto-fix lint issues
npm run format           # Prettier
npm run format:check     # Check formatting
npm test                 # Run all tests
npm run test:watch       # Watch mode
```

### Running a Single Test

```bash
npx vitest run src/schedule.test.ts       # Single file
npx vitest run -t "creates a schedule"    # Single test by name
```

### Pre-commit Checklist

All four must pass before committing:

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

## Complexity Budget

| Metric | Current | Guidance |
|--------|---------|----------|
| Source files | 10 | ~10 |
| Lines of code | ~1,500 | ~1,200-1,500 |
| npm dependencies | 8 | ~10 |
| Config files | 2 | 2 |
| Read entire codebase | ~15 min | ~15 min |

## License

MIT
