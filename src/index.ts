// src/index.ts - Entry point

import { mkdir } from 'fs/promises';

import { initDb } from './memory.js';
import { initSchedules } from './schedule.js';
import { initAgent } from './agent.js';
import { startServer } from './server.js';

const PORT = parseInt(process.env.PORT || '3000', 10);

async function main(): Promise<void> {
  try {
    await mkdir('./data/queue/incoming', { recursive: true });
    await mkdir('./data/queue/processing', { recursive: true });
    await mkdir('./data/queue/outgoing', { recursive: true });
    initDb();
    initSchedules();
    await initAgent();
    await startServer(PORT);
  } catch (e) {
    console.error('Startup failed:', e);
    process.exit(1);
  }
}

main();
