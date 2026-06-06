// src/tools.ts - Tool definitions and execution

import { readFile, writeFile, readdir, mkdir } from 'fs/promises';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import { glob } from 'glob';
import type { Tool, ToolCall, ToolResult } from './types.js';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const MAX_TOOL_OUTPUT = 10000;

export const TOOLS: Tool[] = [
  { name: 'read_file', description: 'Read file contents', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'write_file', description: 'Write content to file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'list_directory', description: 'List files in directory', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] } },
  { name: 'execute_bash', description: 'Execute bash command', parameters: { type: 'object', properties: { command: { type: 'string' }, timeout: { type: 'number' } }, required: ['command'] } },
  { name: 'search_files', description: 'Search files with glob', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } },
  { name: 'web_fetch', description: 'Fetch URL content', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'grep_search', description: 'Search text in files', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } },
];

export async function executeTool(call: ToolCall): Promise<ToolResult> {
  try {
    let output = '';
    switch (call.name) {
      case 'read_file':
        output = await readFile(requireString(call, 'path'), 'utf-8');
        break;
      case 'write_file': {
        const fp = requireString(call, 'path');
        const lastSlash = fp.lastIndexOf('/');
        if (lastSlash > 0) await mkdir(fp.slice(0, lastSlash), { recursive: true });
        await writeFile(fp, requireString(call, 'content'));
        output = `Written: ${fp}`;
        break;
      }
      case 'list_directory':
        output = (await readdir(optionalString(call, 'path') || '.')).join('\n');
        break;
      case 'execute_bash': {
        const { stdout, stderr } = await execAsync(requireString(call, 'command'), { timeout: optionalNumber(call, 'timeout') || 60000 });
        output = stdout || stderr || '[No output]';
        break;
      }
      case 'search_files':
        output = (await glob(requireString(call, 'pattern'))).join('\n') || '[None]';
        break;
      case 'web_fetch': {
        const url = new URL(requireString(call, 'url'));
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('URL must use http or https');
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        output = truncate(text, MAX_TOOL_OUTPUT);
        break;
      }
      case 'grep_search': {
        output = await grepSearch(requireString(call, 'pattern'), optionalString(call, 'path') || '.');
        break;
      }
      default:
        throw new Error(`Unknown: ${call.name}`);
    }
    return { toolCallId: call.id, output };
  } catch (error) {
    return { toolCallId: call.id, output: '', error: String(error) };
  }
}

async function grepSearch(pattern: string, path: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('rg', ['-n', pattern, path], { timeout: 30000 });
    return truncate(stdout || '[No matches]', 5000);
  } catch {
    try {
      const { stdout } = await execFileAsync('grep', ['-rn', pattern, path], { timeout: 30000 });
      return truncate(stdout || '[No matches]', 5000);
    } catch {
      return '[No matches]';
    }
  }
}

function requireString(call: ToolCall, key: string): string {
  const value = call.arguments[key];
  if (typeof value !== 'string' || value.length === 0) throw new Error(`Missing string argument: ${key}`);
  return value;
}

function optionalString(call: ToolCall, key: string): string | undefined {
  const value = call.arguments[key];
  return typeof value === 'string' ? value : undefined;
}

function optionalNumber(call: ToolCall, key: string): number | undefined {
  const value = call.arguments[key];
  return typeof value === 'number' ? value : undefined;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}\n[Truncated]` : value;
}
