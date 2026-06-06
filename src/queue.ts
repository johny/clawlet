// src/queue.ts - File-based message queue

import { readdir, readFile, rename, unlink, writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { ulid } from 'ulid';
import type { QueueMessage } from './types.js';

function queueDir(): string {
  return process.env.QUEUE_DIR || './data/queue';
}

function paths() {
  const d = queueDir();
  return {
    in: join(d, 'incoming'),
    proc: join(d, 'processing'),
    out: join(d, 'outgoing'),
  };
}

export async function initQueue(): Promise<void> {
  const p = paths();
  await Promise.all([mkdir(p.in, { recursive: true }), mkdir(p.proc, { recursive: true }), mkdir(p.out, { recursive: true })]);
}

export async function enqueue(message: Omit<QueueMessage, 'id' | 'timestamp'>): Promise<string> {
  const id = ulid();
  const msg: QueueMessage = { ...message, id, timestamp: Date.now() };
  await writeFile(join(paths().in, `${id}.json`), JSON.stringify(msg, null, 2));
  return id;
}

export async function dequeue(): Promise<QueueMessage | null> {
  const p = paths();
  const files = (await readdir(p.in)).filter((f) => f.endsWith('.json')).sort();
  if (!files.length) return null;

  const file = files[0];
  const src = join(p.in, file);
  const dst = join(p.proc, file);

  try {
    await rename(src, dst);
    return JSON.parse(await readFile(dst, 'utf-8')) as QueueMessage;
  } catch {
    return null;
  }
}

export async function completeQueueItem(id: string, response: string): Promise<void> {
  const p = paths();
  await writeFile(join(p.out, `${id}.json`), JSON.stringify({ id, response, time: Date.now() }));
  try {
    await unlink(join(p.proc, `${id}.json`));
  } catch {
    /* cleanup — file may already be gone */
  }
}

export async function getStats() {
  const p = paths();
  const [i, pr, o] = await Promise.all([readdir(p.in).then((f) => f.filter((x) => x.endsWith('.json')).length), readdir(p.proc).then((f) => f.filter((x) => x.endsWith('.json')).length), readdir(p.out).then((f) => f.filter((x) => x.endsWith('.json')).length)]);
  return { incoming: i, processing: pr, outgoing: o };
}
