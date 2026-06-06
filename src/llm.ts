// src/llm.ts - Dual-tier OpenRouter client

import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';

import type { LLMTier, Tool, CompletionOptions, CompletionResult } from './types.js';

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  throw new Error('OPENROUTER_API_KEY environment variable is required. Copy .env.example to .env and add your API key.');
}

const FAST_MODEL = process.env.CLAWLET_FAST_MODEL || 'meta-llama/llama-3.1-8b-instruct';
const DEEP_MODEL = process.env.CLAWLET_MODEL || 'anthropic/claude-sonnet-4';

const DEFAULT_TEMPS: Record<LLMTier, number> = { fast: 0.3, deep: 0.7 };

const client = new OpenAI({
  baseURL: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
  apiKey,
  defaultHeaders: {
    'HTTP-Referer': process.env.CLAWLET_URL || 'http://localhost:3000',
    'X-Title': 'Clawlet',
  },
});

export async function complete(tier: LLMTier, messages: ChatCompletionMessageParam[], tools?: Tool[], options?: CompletionOptions): Promise<CompletionResult> {
  const toolDefinitions: ChatCompletionTool[] | undefined = tools?.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  const response = await client.chat.completions.create({
    model: tier === 'fast' ? FAST_MODEL : DEEP_MODEL,
    messages,
    tools: toolDefinitions,
    tool_choice: toolDefinitions ? 'auto' : undefined,
    temperature: options?.temperature ?? DEFAULT_TEMPS[tier],
    max_tokens: options?.maxTokens,
    response_format: options?.responseFormat === 'json' ? { type: 'json_object' } : undefined,
  });

  const message = response.choices[0].message;

  return {
    content: message.content || '',
    toolCalls: message.tool_calls
      ?.filter((tc): tc is Extract<typeof tc, { type: 'function' }> => tc.type === 'function')
      .map((tc) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: parseToolArguments(tc.function.arguments),
      })),
  };
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
