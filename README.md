# LeanClaw

A self-hosted AI assistant that thinks for itself. ~800 lines of TypeScript. One Docker container.

**[Documentation →](./docs/spec.md)**

## Quick Start

**Prerequisites:** Node.js 20+ or Docker

### Option 1: Docker (Recommended)

```bash
cp .env.example .env              # Add your OpenRouter API key
docker compose up -d               # Start the container
open http://localhost:3000         # Talk to your bot
```

### Option 2: Development

```bash
cp .env.example .env              # Add your OpenRouter API key
npm install                        # Install dependencies
npm run dev                        # Start with hot reload
open http://localhost:3000         # Talk to your bot
```

## What It Is

LeanClaw runs 24/7 in a Docker container and:

- **Chats with you** through a web dashboard
- **Thinks autonomously** between conversations (reflection loop)
- **Remembers everything** in structured SQLite tables
- **Develops a personality** that evolves from interactions
- **Works with any LLM** via OpenRouter

All in under 1,000 lines of code you can read in 15 minutes.

## Architecture

```
┌──────────────────────────────────────────────┐
│  Docker Container                            │
│                                              │
│  ┌──────────┐   ┌──────────┐   ┌──────────┐ │
│  │  Agent    │──▶│ Autonomy │──▶│ OpenRouter│──── Any LLM
│  │  Core     │   │ Loop     │   │ Client   │ │
│  └────┬─────┘   └──────────┘   └──────────┘ │
│       │                                      │
│  ┌────▼─────┐   ┌──────────┐                │
│  │ Memory   │   │ Dashboard│◀──── You        │
│  │ (SQLite) │   │ (1 HTML) │                 │
│  └──────────┘   └──────────┘                │
└──────────────────────────────────────────────┘
```

**Key Design Decisions:**

- **Single code path** - User chat, autonomy, and tasks all use `runAgent()`
- **File-based queue** - Messages are JSON files moved between directories
- **SQLite for state** - One file, five tables, no external dependencies
- **Sequential processing** - One message at a time, zero race conditions
- **Container isolation** - Security at Docker layer, not app level

## Features

- **Autonomous Reflection** - Bot thinks between conversations, updates memory
- **Structured Memory** - Facts, preferences, and conversation history in SQLite
- **Self-Updating Personality** - Evolves from interactions (lockable)
- **Real-time Dashboard** - Single HTML file with WebSocket updates
- **Token Budget** - Daily limits enforced in SQLite
- **Context Compaction** - Auto-summarizes old conversations

## Configuration

```yaml
# config/rules.yaml
active_hours: "08:00-23:00"
think_interval_minutes: 15
max_daily_tokens: 50000
personality_lock: false
```

```yaml
# config/personality.yaml
name: "Lean"
tone: "direct, warm, occasionally dry"
interests: ["helping the user", "learning new things"]
values: ["honesty", "brevity", "respecting boundaries"]
```

## Complexity Budget

| Metric | LeanClaw | Limit |
|--------|----------|-------|
| Source files | ~7 | ≤ 8 |
| Lines of code | ~800 | ≤ 1,000 |
| npm dependencies | ~6 | ≤ 10 |
| Config files | 2 | 2 |
| Read entire codebase | 15 min | < 15 min |

## Why LeanClaw?

- **OpenClaw** (430k LOC) - Too complex to understand or audit
- **NanoClaw** (~1.5k LOC) - Reactive only, no autonomy
- **TinyClaw** (~400 LOC) - No memory, no personality

LeanClaw sits in the sweet spot: small enough to understand, capable enough to be useful.

## Development

```bash
npm install
npm run dev          # Hot reload
npm test             # Run tests
npm run typecheck    # Type check
npm run lint         # Lint code
```

## License

MIT
