# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

LeanClaw is a self-hosted AI assistant (~1,100 LOC TypeScript) that runs in Docker. It features a dual-loop cognitive architecture: a fast triage path for instant replies, a deep worker for async task processing with tools, and a consolidation cycle for memory management and reflection. Uses OpenRouter (via the OpenAI SDK) with dual-tier LLM calls (fast + deep models). Persistent SQLite memory with episodic, semantic, and personality tables. File-based message queue. Alpine.js dashboard.

**Complexity budget is law**: ≤1,200 LOC, ≤9 source files, ≤10 npm dependencies. Fork instead of bloat.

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

- **agent.ts** — Core dual-loop logic: `processFastPath()` (LLM triage → immediate reply + agenda promotion), `startDeepWorker()` (tool-calling loop with coherence check), `startConsolidationLoop()` (4-step: extract facts, compact episodes, review agenda, reflect). Also loads personality/rules YAML.
- **memory.ts** — SQLite store with 6 tables: episodic, semantic, personality, agenda, work_log, meta. Exports `initDb()` and `getDb()` singleton.
- **agenda.ts** — Working memory CRUD with capacity cap (default 5). Auto-evicts lowest-priority items on overflow.
- **queue.ts** — File-based JSON queue (`data/queue/{incoming,processing,outgoing}/`), atomic file moves, ULID IDs
- **server.ts** — Express HTTP + WebSocket server. Routes: `/api/chat` (POST, non-blocking), `/api/stats`, `/api/memory`, `/api/personality`, `/api/agenda`, `/api/worklog/:id`. WS events: reply, status, thought, snapshot.
- **llm.ts** — Dual-tier OpenRouter client. `complete(tier, messages, tools?, options?)` — fast model (llama-3.1-8b) for triage, deep model (claude-sonnet-4) for reasoning.
- **tools.ts** — 7 tools: read_file, write_file, list_directory, execute_bash, search_files, web_fetch, grep_search. Only used by deep worker.
- **types.ts** — All shared types/interfaces
- **index.ts** — Entry point: mkdir, initDb, initAgent, startServer

Config: `config/rules.yaml` (active hours, think interval, token budget, working memory cap, deep work timeout), `config/personality.yaml`. All rules.yaml fields overridable by env vars. Environment via `.env` only.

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
