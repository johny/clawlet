// src/server.ts - Express + WebSocket server with dual-loop wiring

import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { readFile } from 'fs/promises';
import { join } from 'path';

import { processFastPath, startDeepWorker, startConsolidationLoop } from './agent.js';
import { dequeue, completeQueueItem, initQueue, enqueue } from './queue.js';
import { getStats, getAllSemanticFacts, getPersonality } from './memory.js';
import { getAllAgendaItems, getWorkLog } from './agenda.js';
import type { ReplyEvent, StatusEvent } from './types.js';

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });
const clients = new Set<WebSocket>();

function broadcast(type: string, data: unknown): void {
  const msg = JSON.stringify({ type, data, time: Date.now() });
  clients.forEach((c) => { if (c.readyState === WebSocket.OPEN) c.send(msg); });
}

function onReply(event: ReplyEvent): void {
  broadcast('reply', event);
}

function onStatus(event: StatusEvent): void {
  broadcast('status', event);
}

function onThought(t: string): void {
  broadcast('thought', t);
}

function onMessage(event: ReplyEvent): void {
  broadcast('reply', event);
}

export async function startServer(port: number): Promise<void> {
  await initQueue();

  app.use(express.json());

  // Dashboard
  app.get('/', async (_req, res) => {
    res.send(await readFile(join(process.cwd(), 'dashboard/index.html'), 'utf-8'));
  });

  // Chat API — non-blocking, returns messageId
  app.post('/api/chat', async (req, res) => {
    try {
      const { message, channel = 'dashboard' } = req.body as { message: string; channel?: string };
      const msgId = await enqueue({ channel, from: 'user', content: message });
      res.json({ messageId: msgId });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  // Stats
  app.get('/api/stats', (_req, res) => {
    res.json(getStats());
  });

  // Memory (semantic facts)
  app.get('/api/memory', (_req, res) => {
    res.json(getAllSemanticFacts());
  });

  // Personality
  app.get('/api/personality', (_req, res) => {
    res.json(getPersonality());
  });

  // Agenda
  app.get('/api/agenda', (_req, res) => {
    res.json(getAllAgendaItems());
  });

  // Work log for a specific agenda item
  app.get('/api/worklog/:id', (req, res) => {
    res.json(getWorkLog(req.params.id));
  });

  // WebSocket
  wss.on('connection', (ws) => {
    clients.add(ws);
    // Send snapshot on connect
    ws.send(JSON.stringify({ type: 'snapshot', data: { agenda: getAllAgendaItems() }, time: Date.now() }));
    ws.on('close', () => clients.delete(ws));
  });

  // Start queue processor loop
  void startQueueProcessorLoop();

  // Start deep worker
  void startDeepWorker(onReply, onStatus);

  // Start consolidation loop
  void startConsolidationLoop(onThought, onMessage);

  server.listen(port, () => console.log(`LeanClaw on http://localhost:${port}`));
}

async function startQueueProcessorLoop(): Promise<void> {
  while (true) {
    try {
      const msg = await dequeue();
      if (msg) {
        await processFastPath(msg.content, msg.channel, msg.id, onReply);
        await completeQueueItem(msg.id, 'processed');
      }
    } catch (e) {
      console.error('Queue error:', e);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
