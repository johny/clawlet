// src/tools.ts - Tool definitions and execution

import { readFile, writeFile, readdir, mkdir } from 'fs/promises';
import { exec } from 'child_process';
import { promisify } from 'util';
import { glob } from 'glob';
import type { Tool, ToolCall, ToolResult } from './types.js';

const execAsync = promisify(exec);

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
        output = await readFile(call.arguments.path as string, 'utf-8');
        break;
      case 'write_file': {
        const fp = call.arguments.path as string;
        const lastSlash = fp.lastIndexOf('/');
        if (lastSlash > 0) await mkdir(fp.slice(0, lastSlash), { recursive: true });
        await writeFile(fp, call.arguments.content as string);
        output = `Written: ${fp}`;
        break;
      }
      case 'list_directory':
        output = (await readdir((call.arguments.path as string) || '.')).join('\n');
        break;
      case 'execute_bash': {
        const { stdout, stderr } = await execAsync(call.arguments.command as string, { timeout: (call.arguments.timeout as number) || 60000 });
        output = stdout || stderr || '[No output]';
        break;
      }
      case 'search_files':
        output = (await glob(call.arguments.pattern as string)).join('\n') || '[None]';
        break;
      case 'web_fetch': {
        const res = await fetch(call.arguments.url as string);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        output = text.slice(0, 10000) + (text.length > 10000 ? '\n[Truncated]' : '');
        break;
      }
      case 'grep_search': {
        try {
          const { stdout } = await execAsync(`rg -n "${call.arguments.pattern}" "${call.arguments.path || '.'}" 2>/dev/null || grep -rn "${call.arguments.pattern}" "${call.arguments.path || '.'}" 2>/dev/null || echo "[No matches]"`, { timeout: 30000 });
          output = stdout.slice(0, 5000);
        } catch { output = '[No matches]'; }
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
