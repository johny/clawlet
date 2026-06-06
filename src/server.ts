// src/server.ts - Express + WebSocket server with dual-loop wiring

import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { readFile } from 'fs/promises';
import { join } from 'path';

import { complete } from './llm.js';
import { processFastPath, startDeepWorker, startConsolidationLoop } from './agent.js';
import { dequeue, completeQueueItem, initQueue, enqueue } from './queue.js';
import { getStats, getAllSemanticFacts, getPersonality } from './memory.js';
import { getAllAgendaItems, getWorkLog } from './agenda.js';
import { getAllSchedules, createSchedule, updateSchedule, deleteSchedule, toggleSchedule, getSchedule } from './schedule.js';
import type { ReplyEvent, StatusEvent, WorklogEvent, Domain } from './types.js';

const VALID_DOMAINS: Domain[] = ['technical', 'personal', 'creative', 'scheduling', 'general'];

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });
const clients = new Set<WebSocket>();

function broadcast(type: string, data: unknown): void {
  const msg = JSON.stringify({ type, data, time: Date.now() });
  clients.forEach((c) => {
    if (c.readyState === WebSocket.OPEN) c.send(msg);
  });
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
function onWorklog(event: WorklogEvent): void {
  broadcast('worklog', event);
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
      if (typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'message is required' });
        return;
      }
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

  // --- Schedules API ---

  app.get('/api/schedules', (_req, res) => {
    res.json(getAllSchedules());
  });

  app.post('/api/schedules', (req, res) => {
    try {
      const { description, cron_expression, domain, priority } = req.body as {
        description: string;
        cron_expression: string;
        domain?: string;
        priority?: number;
      };
      if (typeof description !== 'string' || typeof cron_expression !== 'string') {
        res.status(400).json({ error: 'description and cron_expression are required' });
        return;
      }
      const schedule = createSchedule(description, cron_expression, parseDomain(domain), priority);
      res.json(schedule);
    } catch (e) {
      res.status(400).json({ error: String(e) });
    }
  });

  app.put('/api/schedules/:id', (req, res) => {
    try {
      updateSchedule(req.params.id, req.body as Record<string, unknown>);
      res.json(getSchedule(req.params.id));
    } catch (e) {
      res.status(400).json({ error: String(e) });
    }
  });

  app.delete('/api/schedules/:id', (req, res) => {
    deleteSchedule(req.params.id);
    res.json({ ok: true });
  });

  app.patch('/api/schedules/:id/toggle', (req, res) => {
    res.json(toggleSchedule(req.params.id));
  });

  app.post('/api/schedules/parse', async (req, res) => {
    try {
      const { text } = req.body as { text: string };
      if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'text is required' });
        return;
      }
      const result = await complete(
        'fast',
        [
          { role: 'system', content: 'Parse this natural language schedule into structured data. Respond with JSON only:\n{"description": "what to do", "cron_expression": "* * * * *", "domain": "general", "priority": 3}\nUse standard 5-field cron syntax. If you cannot parse a valid schedule, set cron_expression to null.' },
          { role: 'user', content: text },
        ],
        undefined,
        { responseFormat: 'json', maxTokens: 200 },
      );
      res.json(JSON.parse(result.content));
    } catch (e) {
      res.status(400).json({ error: String(e) });
    }
  });

  // WebSocket
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.send(JSON.stringify({ type: 'snapshot', data: { agenda: getAllAgendaItems(), schedules: getAllSchedules() }, time: Date.now() }));
    ws.on('close', () => clients.delete(ws));
  });

  // Start loops
  void startQueueProcessorLoop();
  void startDeepWorker(onReply, onStatus, onWorklog);
  void startConsolidationLoop(onThought, onMessage);

  server.listen(port, () => console.log(`Clawlet on http://localhost:${port}`));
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

function parseDomain(value: unknown): Domain {
  return VALID_DOMAINS.includes(value as Domain) ? (value as Domain) : 'general';
}
