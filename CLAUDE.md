# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Clawlet is a self-hosted AI assistant (~1,600 LOC TypeScript) that runs in Docker. It features a dual-loop cognitive architecture: a fast triage path for instant replies (with heuristic short-circuits for greetings/cancellations), a deep worker for async task processing with tools, and a consolidation cycle for memory management, confidence decay, and reflection. Uses OpenRouter (via the OpenAI SDK) with dual-tier LLM calls (fast + deep models). Persistent SQLite memory with episodic, semantic, personality, and schedules tables. JSONL append-only safety log with monthly rotation. Domain-routed context assembly (technical, personal, creative, scheduling, general). File-based message queue. Alpine.js dashboard with live worklog streaming.

**Complexity budget is guidance**: ~1,200–1,500 LOC, ≤10 source files, ≤10 npm dependencies. Fork instead of bloat.

## Commands

```bash
npm run dev              # Development with hot reload (tsx watch)
npm run build            # TypeScript → dist/
npm start                # Production start
npm run typecheck        # Type check only
npm run lint             # ESLint
npm run format           # Prettier
npm test                 # Vitest
npx vitest run src/foo.test.ts          # Single test file
npx vitest run -t "test name"           # Single test by name
npx vitest --watch                      # Watch mode
docker build .                          # Build container
```

Pre-commit: typecheck → lint → test → build must all pass.

## Architecture

Three independent loops process work concurrently:

1. **Queue processor** — polls incoming queue every 100ms, runs fast path triage
2. **Deep worker** — polls agenda every 1s, processes tasks with tools
3. **Consolidation** — runs every N minutes during active hours, extracts facts, compacts memory, reflects

### Source files

- **agent.ts** — Core dual-loop logic: `processFastPath()` (heuristic short-circuits + LLM triage → immediate reply + agenda promotion with domain), `startDeepWorker()` (tool-calling loop with coherence check, worklog broadcasting), `startConsolidationLoop()` (schedule checking, extract facts, confidence decay, compact episodes, review agenda, reflect with never-list evolution). Also loads personality/rules YAML and personality `never` list.
- **memory.ts** — SQLite store with 7 tables: episodic, semantic, personality, agenda, work_log, meta, schedules. JSONL append-only safety log (`data/episodic-YYYY-MM.jsonl`). Domain-filtered fact retrieval via `getRelevantFacts()`. Confidence decay via `decayStaleConfidence()`. Exports `initDb()` and `getDb()` singleton.
- **schedule.ts** — Cron-based scheduled tasks. CRUD operations, due-check, cron parsing via `cron-parser`. Schedules fire through agenda at consolidation time.
- **agenda.ts** — Working memory CRUD with capacity cap (default 5). Auto-evicts lowest-priority items on overflow. Domain tagging.
- **queue.ts** — File-based JSON queue (`data/queue/{incoming,processing,outgoing}/`), atomic file moves, ULID IDs
- **server.ts** — Express HTTP + WebSocket server. Routes: `/api/chat`, `/api/stats`, `/api/memory`, `/api/personality`, `/api/agenda`, `/api/worklog/:id`, `/api/schedules` (CRUD + toggle + parse). WS events: reply, status, thought, snapshot, worklog.
- **llm.ts** — Dual-tier OpenRouter client. `complete(tier, messages, tools?, options?)` — fast model (llama-3.1-8b) for triage, deep model (claude-sonnet-4) for reasoning.
- **tools.ts** — 7 tools: read_file, write_file, list_directory, execute_bash, search_files, web_fetch, grep_search. Only used by deep worker.
- **types.ts** — All shared types/interfaces including Domain, Schedule, WorklogEvent
- **index.ts** — Entry point: mkdir, initDb, initSchedules, initAgent, startServer

Config: `config/rules.yaml` (active hours, think interval, token budget, working memory cap, deep work timeout, confidence decay params), `config/personality.yaml` (name, traits, never list). All rules.yaml fields overridable by env vars. Environment via `.env` only.

## Code Style

- **Files**: kebab-case.ts. **Functions**: camelCase. **Types**: PascalCase. **Constants**: UPPER_SNAKE_CASE. **DB tables**: snake_case.
- Strict TypeScript. Explicit return types on exports. No `any` — use `unknown` with type guards.
- All types in `src/types.ts`. Use `import type` for type-only imports. No barrel files.
- Import order: builtins → npm → local, with blank lines between groups.
- File structure: imports → types → constants → exported functions → private functions.
- Tests co-located: `foo.ts` → `foo.test.ts`. Mock external services. Keep tests < 100ms.
- SQLite only. Parameterized queries only. Idempotent migrations.
- Only add dependencies if Node.js builtins can't do it and package is well-maintained.

## Design Principles

1. **Fits in your head** — Understand entire codebase in 15 minutes
2. **Queue everything** — Debug with `ls` and `cat`
3. **Separate conversation from cognition** — Fast path replies instantly, deep worker thinks asynchronously
4. **All intelligence in the cloud** — Local process is a thin orchestrator
5. **Observe, don't control** — Dashboard is a window, not a control plane
