import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { runScript } from './fakes.js';

// The execution file is written in the folder the script runs in, so EXECUTION_FILE can be relative
async function claudeError(content, file = 'execution.json') {
  return runScript('claude-error/claude-error.sh', {
    env: { EXECUTION_FILE: file },
    setup: async (dir) => {
      if (content !== undefined) {
        await writeFile(join(dir, 'execution.json'), typeof content === 'string' ? content : JSON.stringify(content));
      }
    },
  });
}

const result = (fields) => ({ type: 'result', subtype: 'success', ...fields });

describe('claude error', () => {
  test('shows the API error a session ended with, and nothing else of the session', async () => {
    const run = await claudeError([
      { type: 'system', subtype: 'init', message: 'the session prompt' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'what Claude read' }] } },
      result({ is_error: true, api_error_status: 400, result: 'Credit balance is too low' }),
    ]);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      '::error title=Claude session failed::Claude session failed (API status 400): Credit balance is too low\n',
    );
  });

  test('names the subtype of a session that stopped without a message', async () => {
    const run = await claudeError([result({ subtype: 'error_max_turns', is_error: true })]);

    expect(run.stdout).toBe(
      '::error title=Claude session failed::Claude session failed (error_max_turns): no message\n',
    );
  });

  test('keeps the message on one line, short and with % escaped', async () => {
    const run = await claudeError([result({ is_error: true, result: `line 1\nline 2\r\n50% ${'x'.repeat(600)}` })]);

    const [line, ...rest] = run.stdout.split('\n').filter(Boolean);
    expect(rest).toEqual([]);
    expect(line).toMatch(/^::error title=Claude session failed::Claude session failed: line 1 line 2 50%25 x+…$/);
    expect(line.length).toBeLessThan(600);
  });

  test('reads the last result of the session', async () => {
    const run = await claudeError([
      result({ is_error: true, result: 'an earlier failure' }),
      result({ is_error: true, result: 'the last failure' }),
    ]);

    expect(run.stdout).toContain('Claude session failed: the last failure');
    expect(run.stdout).not.toContain('earlier');
  });

  test('accepts a single result object', async () => {
    const run = await claudeError(result({ is_error: true, result: 'boom' }));

    expect(run.stdout).toBe('::error title=Claude session failed::Claude session failed: boom\n');
  });

  test('says nothing about a session that succeeded', async () => {
    const run = await claudeError([result({ is_error: false, result: 'Done: 100% of the tests pass' })]);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe('');
  });

  test.each([
    ['is missing', undefined],
    ['is empty', ''],
    ['has no result', [{ type: 'system', subtype: 'init' }]],
  ])('says nothing when the file %s', async (_, content) => {
    const run = await claudeError(content);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe('');
  });

  test('says nothing without the input, when the action failed before Claude ran', async () => {
    const run = await claudeError(undefined, '');

    expect(run.code).toBe(0);
    expect(run.stdout).toBe('');
  });

  test('warns without failing when the file is not JSON', async () => {
    const run = await claudeError('not json');

    expect(run.code).toBe(0);
    expect(run.stdout).toBe('::warning::Could not read the Claude execution file\n');
  });
});
