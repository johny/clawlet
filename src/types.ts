// src/types.ts - Shared interfaces for dual-loop cognitive architecture

export type LLMTier = 'fast' | 'deep';
export type Domain = 'technical' | 'personal' | 'creative' | 'scheduling' | 'general';

export interface CompletionOptions {
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'json' | 'text';
}

export interface CompletionResult {
  content: string;
  toolCalls?: ToolCall[];
}

export interface TriageResult {
  reply: string;
  needsDeepWork: boolean;
  taskSummary: string;
  priority: number;
  domain: Domain;
}

export interface EpisodicMessage {
  id: string;
  role: string;
  content: string;
  channel?: string;
  metadata?: string;
  timestamp: number;
}

export interface SemanticFact {
  id: string;
  category: string;
  content: string;
  confidence: number;
  last_referenced?: number;
  source_episode?: string;
  created_at: number;
  updated_at: number;
}

export interface PersonalityEntry {
  key: string;
  value: string;
  updated_at: number;
  reason: string;
}

export interface AgendaItem {
  id: string;
  summary: string;
  status: string;
  priority: number;
  domain?: Domain;
  parent_id?: string;
  origin_msg?: string;
  notes?: string;
  result?: string;
  created_at: number;
  updated_at: number;
}

export interface WorkLogEntry {
  id: string;
  agenda_id: string;
  step: number;
  content: string;
  timestamp: number;
}

export interface ReplyEvent {
  content: string;
  channel?: string;
  async?: boolean;
  proactive?: boolean;
  re?: string;
}

export interface StatusEvent {
  task: string;
  state: 'working' | 'done' | 'cancelled';
  agendaId?: string;
}

export interface WorklogEvent {
  agendaId: string;
  step: number;
  content: string;
  timestamp: number;
}

export interface Personality {
  name: string;
  tone: string;
  interests: string[];
  values: string[];
  quirks: string[];
  never: string[];
}

export interface Rules {
  activeHours: string;
  thinkIntervalMinutes: number;
  maxDailyTokens: number;
  forbiddenTopics: string[];
  personalityLock: boolean;
  workingMemoryCap: number;
  deepWorkTimeoutMinutes: number;
  confidenceDecayCycles: number;
  confidenceDecayRate: number;
  confidenceArchiveBelow: number;
}

export interface AgentContext {
  personality: Personality;
  rules: Rules;
}

export interface QueueMessage {
  id: string;
  channel: 'dashboard' | string;
  from: string;
  content: string;
  timestamp: number;
  replyTo?: string;
}

export interface Schedule {
  id: string;
  description: string;
  cron_expression: string;
  domain: Domain;
  priority: number;
  enabled: number;
  next_run: number;
  last_run: number | null;
  created_at: number;
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  output: string;
  error?: string;
}

export type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
