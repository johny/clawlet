import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, readdirSync } from 'fs';
import { join } from 'path';

import { initQueue, enqueue, dequeue, completeQueueItem, getStats } from './queue.js';

const TEST_QUEUE_DIR = join(process.cwd(), 'data/test-queue-' + Date.now());

beforeEach(async () => {
  process.env.QUEUE_DIR = TEST_QUEUE_DIR;
  mkdirSync(TEST_QUEUE_DIR, { recursive: true });
  await initQueue();
});

afterEach(() => {
  rmSync(TEST_QUEUE_DIR, { recursive: true, force: true });
});

describe('enqueue', () => {
  it('creates a JSON file in incoming/', async () => {
    const id = await enqueue({ channel: 'test', from: 'user', content: 'hello' });
    expect(id).toBeTruthy();
    const files = readdirSync(join(TEST_QUEUE_DIR, 'incoming'));
    expect(files).toHaveLength(1);
    expect(files[0]).toContain('.json');
  });
});

describe('dequeue', () => {
  it('moves file from incoming to processing', async () => {
    await enqueue({ channel: 'test', from: 'user', content: 'msg1' });
    const msg = await dequeue();
    expect(msg).toBeTruthy();
    expect(msg!.content).toBe('msg1');
    expect(readdirSync(join(TEST_QUEUE_DIR, 'incoming'))).toHaveLength(0);
    expect(readdirSync(join(TEST_QUEUE_DIR, 'processing'))).toHaveLength(1);
  });

  it('returns null when queue is empty', async () => {
    const msg = await dequeue();
    expect(msg).toBeNull();
  });
});

describe('completeQueueItem', () => {
  it('writes response to outgoing and cleans processing', async () => {
    const id = await enqueue({ channel: 'test', from: 'user', content: 'msg' });
    await dequeue();
    await completeQueueItem(id, 'done');
    expect(readdirSync(join(TEST_QUEUE_DIR, 'processing'))).toHaveLength(0);
    expect(readdirSync(join(TEST_QUEUE_DIR, 'outgoing'))).toHaveLength(1);
  });
});

describe('FIFO ordering', () => {
  it('dequeues messages in order', async () => {
    await enqueue({ channel: 'test', from: 'user', content: 'first' });
    // Small delay to ensure different ULIDs
    await new Promise((r) => setTimeout(r, 5));
    await enqueue({ channel: 'test', from: 'user', content: 'second' });
    const msg1 = await dequeue();
    const msg2 = await dequeue();
    expect(msg1!.content).toBe('first');
    expect(msg2!.content).toBe('second');
  });
});

describe('getStats', () => {
  it('returns counts for each subdirectory', async () => {
    await enqueue({ channel: 'test', from: 'user', content: 'msg1' });
    await enqueue({ channel: 'test', from: 'user', content: 'msg2' });
    const stats1 = await getStats();
    expect(stats1.incoming).toBe(2);
    expect(stats1.processing).toBe(0);
    expect(stats1.outgoing).toBe(0);

    const msg = await dequeue();
    const stats2 = await getStats();
    expect(stats2.incoming).toBe(1);
    expect(stats2.processing).toBe(1);

    await completeQueueItem(msg!.id, 'done');
    const stats3 = await getStats();
    expect(stats3.processing).toBe(0);
    expect(stats3.outgoing).toBe(1);
  });
});
