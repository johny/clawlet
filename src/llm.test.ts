import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockCreate } = vi.hoisted(() => {
  process.env.OPENROUTER_API_KEY = 'test-key';
  const mockCreate = vi.fn();
  return { mockCreate };
});

vi.mock('openai', () => {
  return {
    default: class {
      chat = { completions: { create: mockCreate } };
    },
  };
});

import { complete } from './llm.js';

beforeEach(() => {
  mockCreate.mockReset();
});

describe('complete', () => {
  it('calls fast model for fast tier', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: '{"reply":"hi"}', tool_calls: undefined } }],
    });

    const result = await complete('fast', [{ role: 'user', content: 'hello' }]);
    expect(result.content).toBe('{"reply":"hi"}');
    expect(result.toolCalls).toBeUndefined();
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: expect.stringContaining('llama') }),
    );
  });

  it('calls deep model for deep tier', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: 'deep response', tool_calls: undefined } }],
    });

    await complete('deep', [{ role: 'user', content: 'think hard' }]);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: expect.stringContaining('claude') }),
    );
  });

  it('passes tools when provided', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: 'ok', tool_calls: undefined } }],
    });

    const tools = [{ name: 'test_tool', description: 'A test', parameters: { type: 'object', properties: {} } }];
    await complete('deep', [{ role: 'user', content: 'use tool' }], tools);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: [{ type: 'function', function: { name: 'test_tool', description: 'A test', parameters: { type: 'object', properties: {} } } }],
        tool_choice: 'auto',
      }),
    );
  });

  it('returns parsed tool calls', async () => {
    mockCreate.mockResolvedValue({
      choices: [{
        message: {
          content: '',
          tool_calls: [
            { id: 'tc1', type: 'function', function: { name: 'read_file', arguments: '{"path":"/tmp/test"}' } },
          ],
        },
      }],
    });

    const result = await complete('deep', [{ role: 'user', content: 'read file' }]);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls![0].id).toBe('tc1');
    expect(result.toolCalls![0].name).toBe('read_file');
    expect(result.toolCalls![0].arguments).toEqual({ path: '/tmp/test' });
  });

  it('applies json response format option', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: '{}', tool_calls: undefined } }],
    });

    await complete('fast', [{ role: 'user', content: 'json' }], undefined, { responseFormat: 'json', maxTokens: 100 });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        response_format: { type: 'json_object' },
        max_tokens: 100,
      }),
    );
  });

  it('applies custom temperature', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: 'ok', tool_calls: undefined } }],
    });

    await complete('fast', [{ role: 'user', content: 'test' }], undefined, { temperature: 0.9 });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ temperature: 0.9 }),
    );
  });

  it('returns empty string when content is null', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: null, tool_calls: undefined } }],
    });

    const result = await complete('fast', [{ role: 'user', content: 'test' }]);
    expect(result.content).toBe('');
  });

  it('omits tools and tool_choice when no tools provided', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: 'hi', tool_calls: undefined } }],
    });

    await complete('fast', [{ role: 'user', content: 'hi' }]);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ tools: undefined, tool_choice: undefined }),
    );
  });
});
