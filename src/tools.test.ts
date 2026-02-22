import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';

import { TOOLS, executeTool } from './tools.js';

const TMP = join(process.cwd(), 'data/test-tools-' + Date.now());

beforeEach(() => {
  mkdirSync(TMP, { recursive: true });
});

afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe('TOOLS', () => {
  it('exports 7 tool definitions', () => {
    expect(TOOLS).toHaveLength(7);
    for (const t of TOOLS) {
      expect(t.name).toBeTruthy();
      expect(t.description).toBeTruthy();
      expect(t.parameters).toBeTruthy();
    }
  });
});

describe('executeTool', () => {
  it('read_file reads file contents', async () => {
    const fp = join(TMP, 'hello.txt');
    writeFileSync(fp, 'hello world');
    const result = await executeTool({ id: 'tc1', name: 'read_file', arguments: { path: fp } });
    expect(result.output).toBe('hello world');
    expect(result.error).toBeUndefined();
    expect(result.toolCallId).toBe('tc1');
  });

  it('read_file returns error for missing file', async () => {
    const result = await executeTool({ id: 'tc1', name: 'read_file', arguments: { path: join(TMP, 'nope.txt') } });
    expect(result.error).toBeTruthy();
    expect(result.output).toBe('');
  });

  it('write_file creates file with content', async () => {
    const fp = join(TMP, 'out.txt');
    const result = await executeTool({ id: 'tc2', name: 'write_file', arguments: { path: fp, content: 'written' } });
    expect(result.output).toContain('Written');
    expect(readFileSync(fp, 'utf-8')).toBe('written');
  });

  it('write_file creates parent directories', async () => {
    const fp = join(TMP, 'sub/dir/file.txt');
    const result = await executeTool({ id: 'tc2', name: 'write_file', arguments: { path: fp, content: 'deep' } });
    expect(result.output).toContain('Written');
    expect(readFileSync(fp, 'utf-8')).toBe('deep');
  });

  it('list_directory lists files', async () => {
    writeFileSync(join(TMP, 'a.txt'), '');
    writeFileSync(join(TMP, 'b.txt'), '');
    const result = await executeTool({ id: 'tc3', name: 'list_directory', arguments: { path: TMP } });
    expect(result.output).toContain('a.txt');
    expect(result.output).toContain('b.txt');
  });

  it('execute_bash runs a command', async () => {
    const result = await executeTool({ id: 'tc4', name: 'execute_bash', arguments: { command: 'echo hello_from_bash' } });
    expect(result.output.trim()).toBe('hello_from_bash');
  });

  it('execute_bash returns stderr on error', async () => {
    const result = await executeTool({ id: 'tc4', name: 'execute_bash', arguments: { command: 'echo err >&2' } });
    expect(result.output.trim()).toBe('err');
  });

  it('execute_bash returns error for failing command', async () => {
    const result = await executeTool({ id: 'tc4', name: 'execute_bash', arguments: { command: 'exit 1' } });
    expect(result.error).toBeTruthy();
  });

  it('search_files finds matching files', async () => {
    writeFileSync(join(TMP, 'foo.ts'), '');
    writeFileSync(join(TMP, 'bar.js'), '');
    const result = await executeTool({ id: 'tc5', name: 'search_files', arguments: { pattern: join(TMP, '*.ts') } });
    expect(result.output).toContain('foo.ts');
    expect(result.output).not.toContain('bar.js');
  });

  it('search_files returns [None] for no matches', async () => {
    const result = await executeTool({ id: 'tc5', name: 'search_files', arguments: { pattern: join(TMP, '*.xyz') } });
    expect(result.output).toBe('[None]');
  });

  it('grep_search finds pattern in files', async () => {
    writeFileSync(join(TMP, 'code.ts'), 'function hello() {}\nconst x = 1;');
    const result = await executeTool({ id: 'tc7', name: 'grep_search', arguments: { pattern: 'hello', path: TMP } });
    expect(result.output).toContain('hello');
  });

  it('grep_search returns [No matches] for missing pattern', async () => {
    writeFileSync(join(TMP, 'code.ts'), 'nothing here');
    const result = await executeTool({ id: 'tc7', name: 'grep_search', arguments: { pattern: 'zzz_not_found_zzz', path: TMP } });
    expect(result.output).toContain('[No matches]');
  });

  it('unknown tool returns error', async () => {
    const result = await executeTool({ id: 'tc99', name: 'nonexistent_tool', arguments: {} });
    expect(result.error).toContain('Unknown');
  });
});
