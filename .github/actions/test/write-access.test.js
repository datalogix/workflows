import { describe, expect, test } from 'vitest';
import { runScript, unmatchedReads } from './fakes.js';

const PERMISSION = 'collaborators/alice/permission';

async function writeAccess(rule) {
  const result = await runScript('write-access/write-access.sh', {
    env: { SENDER: 'alice' },
    gh: [{ match: PERMISSION, ...rule }],
  });
  expect(unmatchedReads(result)).toEqual([]);
  return result;
}

describe('write access', () => {
  test.each(['admin', 'maintain', 'write'])('lets %s through', async (permission) => {
    const result = await writeAccess({ stdout: { permission } });

    expect(result.code).toBe(0);
    expect(result.outputs).toEqual({});
    expect(result.stdout).not.toContain('::notice::');
  });

  test.each(['triage', 'read', 'none'])('skips %s with a notice', async (permission) => {
    const result = await writeAccess({ stdout: { permission } });

    expect(result.code).toBe(0);
    expect(result.outputs).toEqual({ skip: 'true' });
    expect(result.stdout).toContain(`::notice::alice needs write access for Claude to run (has '${permission}')`);
  });

  test('skips a user without access to the repository', async () => {
    const result = await writeAccess({ code: 1, stderr: 'gh: Not Found (HTTP 404)' });

    expect(result.code).toBe(0);
    expect(result.outputs).toEqual({ skip: 'true' });
    expect(result.stdout).toContain("(has 'none')");
  });

  test('lets a bot through only when allowed-bots names it, without reading its permission', async () => {
    const bot = async (env) => runScript('write-access/write-access.sh', { env: { SENDER_TYPE: 'Bot', ...env } });

    for (const ALLOWED_BOTS of ['renovate', 'renovate[bot]', ' Renovate ', 'dependabot, renovate', '*']) {
      const result = await bot({ SENDER: 'renovate[bot]', ALLOWED_BOTS });
      expect(result.code).toBe(0);
      expect(result.outputs).toEqual({});
      expect(result.stdout).toContain('::notice::renovate[bot] is a bot in allowed-bots');
      expect(unmatchedReads(result)).toEqual([]);
    }
    for (const ALLOWED_BOTS of ['', 'dependabot', ',']) {
      const result = await bot({ SENDER: 'renovate[bot]', ALLOWED_BOTS });
      expect(result.code).toBe(0);
      expect(result.outputs).toEqual({ skip: 'true' });
      expect(result.stdout).toContain('runs Claude only when allowed-bots names it');
    }
    // A login ending in [bot] is a bot even when the event does not say so
    const unnamed = await runScript('write-access/write-access.sh', { env: { SENDER: 'renovate[bot]' } });
    expect(unnamed.outputs).toEqual({ skip: 'true' });
  });

  test('reads the permission of a user even when allowed-bots is every bot', async () => {
    const result = await runScript('write-access/write-access.sh', {
      env: { SENDER: 'alice', ALLOWED_BOTS: '*' },
      gh: [{ match: PERMISSION, stdout: { permission: 'read' } }],
    });
    expect(result.outputs).toEqual({ skip: 'true' });
  });

  test('fails on any other error, which is not a lack of access', async () => {
    const result = await writeAccess({ code: 1, stderr: 'gh: Server Error (HTTP 500)' });

    expect(result.code).toBe(1);
    expect(result.outputs).toEqual({});
    expect(result.stdout).toContain('::error::Could not read the permission of alice: gh: Server Error (HTTP 500)');
  });
});
