import { expect, test, vi } from 'vitest';
import { inspectRelease } from '../kinds/package/release.js';
import { renderPackageWorkflow, V2_CLAUDE_JOB, V2_RELEASE_JOB, workflowAnswers } from '../kinds/package/workflow.js';
import { hasJob, parseInputs } from '../lib/workflow-file.js';
import jsPackage from '../stacks/js/package.js';
import laravelPackage from '../stacks/laravel/package.js';
import { fakeGitHub, folder, PACKAGE_STATE, runResults, tempRoot } from './helpers.js';

// Quiet progress bars: the tests read the results, not the terminal
vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal()),
  progress: () => ({ start() {}, message() {}, advance() {}, stop() {} }),
}));

const answersOf = (workflow) => workflowAnswers(parseInputs(workflow), workflow);

test('writes release only with releases on, as an input of the pipeline job', async () => {
  const off = await renderPackageWorkflow('', 'main', { release: false });
  expect(parseInputs(off).release).toBeUndefined();
  expect(answersOf(off).release).toBe(false);

  const on = await renderPackageWorkflow('', 'main', { release: true, stack: 'laravel' });
  expect(parseInputs(on)).toStrictEqual({ release: 'true' });
  expect(hasJob(on, V2_RELEASE_JOB)).toBe(false);
  // The file grants what package.yml's jobs ask for, releases included
  expect(on).toMatch(
    /^permissions:\n {2}contents: write\n {2}pull-requests: write\n(?: {2}.*\n)* {2}id-token: write$/m,
  );
  expect(answersOf(on).release).toBe(true);

  // Unanswered: kept; turned off: gone
  expect(parseInputs(await renderPackageWorkflow(on, 'main', {})).release).toBe('true');
  expect(parseInputs(await renderPackageWorkflow(on, 'main', { release: false })).release).toBeUndefined();
});

test('writes the stack and the language once, in the pipeline job', async () => {
  const js = await renderPackageWorkflow('', 'main', { release: true, stack: 'js', language: 'pt-BR' });
  expect(parseInputs(js)).toStrictEqual({ stack: 'js', release: 'true', language: 'pt-BR' });
  expect(answersOf(js).language).toBe('pt-BR');
});

test('moves the claude and release jobs of a v2 file into the pipeline job', async () => {
  const v2 = [
    'name: datalogix',
    'on:',
    '  push:',
    '    branches: [main]',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  pipeline:',
    '    uses: datalogix/workflows/.github/workflows/package.yml@v2',
    '    secrets: inherit',
    '    with:',
    '      pint: false',
    '',
    '  claude:',
    '    needs: pipeline',
    '    uses: datalogix/workflows/.github/workflows/package-claude.yml@v2',
    '    with:',
    '      tests-result: ${{ needs.pipeline.result }}',
    '      claude: true',
    '      risk-gate: true',
    '      model: sonnet',
    '      language: en',
    '',
    '  release:',
    '    needs: pipeline',
    '    uses: datalogix/workflows/.github/workflows/package-release.yml@v2',
    '    with:',
    '      stack: laravel',
    '',
  ].join('\n');
  const answers = answersOf(v2);
  expect(answers).toMatchObject({ claude: true, riskGate: true, release: true, language: 'en', pint: false });

  // Unanswered, setup keeps what the file says, now in the pipeline job
  const v3 = await renderPackageWorkflow(v2, 'main', {});
  expect(hasJob(v3, V2_CLAUDE_JOB)).toBe(false);
  expect(hasJob(v3, V2_RELEASE_JOB)).toBe(false);
  expect(v3).toContain('package.yml@v3');
  // The layers v2 had off by default and the file left off are written off: v3 turns them on by default
  expect(parseInputs(v3)).toStrictEqual({
    pint: 'false',
    claude: 'true',
    review: 'false',
    'security-review': 'false',
    'risk-gate': 'true',
    'fix-security': 'false',
    language: 'en',
    model: 'sonnet',
    release: 'true',
  });
  expect(answersOf(v3)).toMatchObject({
    claude: true,
    review: false,
    securityReview: false,
    riskGate: true,
    fixSecurity: false,
    release: true,
    language: 'en',
  });
  // Answered, only the layers that are off are written
  const answered = parseInputs(await renderPackageWorkflow(v2, 'main', { ...answers, review: true }));
  expect(answered).toMatchObject({ 'security-review': 'false', 'fix-security': 'false' });
  expect(answered).not.toHaveProperty('claude');
  expect(answered).not.toHaveProperty('review');
  // The events of the layers that are on: claude and the risk gate
  expect(v3).toContain('  issue_comment:');
  expect(v3).toContain('  pull_request_review:');
  // Answered, it writes the same
  expect(await renderPackageWorkflow(v3, 'main', {})).toBe(v3);

  // A v2 file without language wrote in pt-BR, its default: it stays so, now that the default is en
  const portuguese = v2.replace('      language: en\n', '');
  expect(parseInputs(await renderPackageWorkflow(portuguese, 'main', {})).language).toBe('pt-BR');
  expect(answersOf(portuguese).language).toBe('pt-BR');
});

test('asks for the release App without it, and for an npm token only for a js package', () => {
  const steps = (kind) => Object.fromEntries(kind.setup.steps().map((step) => [step.id, step]));
  const state = { ...PACKAGE_STATE };
  const laravel = steps(laravelPackage);
  const js = steps(jsPackage);
  expect(laravel.release.flag).toBe('release');
  expect(laravel.releaseAppClientId.when({ release: true }, { state })).toBe(true);
  expect(laravel.releaseAppClientId.when({ release: true }, { state: { ...state, releaseApp: true } })).toBe(false);
  expect(laravel.releaseAppClientId.when({ release: false }, { state })).toBe(false);
  expect(laravel.npmToken.when({ release: true }, { state })).toBe(false);
  expect(js.npmToken.when({ release: true }, { state })).toBe(true);
  expect(js.npmToken.when({ release: true }, { state: { ...state, npmToken: true } })).toBe(false);
  // The language is asked for the release pull request too
  expect(laravel.language.when({ release: true }, { state })).toBe(true);
});

test('stores the npm token, and tells what releases need by hand', async (t) => {
  const root = await tempRoot(t, 'release-');
  const stored = [];
  const github = fakeGitHub({ setSecret: async (name) => stored.push(name) });
  const answers = { repository: 'datalogix/lib', solo: true, release: true, npmToken: ' npm_x ' };
  const results = await runResults(jsPackage.setup.tasks(answers, { github, root, state: PACKAGE_STATE }));
  expect(results.every((result) => result.ok)).toBe(true);
  expect(stored).toStrictEqual(['NPM_TOKEN']);

  const steps = jsPackage.setup.nextSteps(
    { ...answers, npmToken: '' },
    { results, state: { ...PACKAGE_STATE, canProtect: true, npmName: '@acme/lib' } },
  );
  expect(steps).toContainEqual(expect.stringContaining('Contents: Read and write'));
  expect(steps).toContainEqual(expect.stringContaining('a protected branch cannot merge it'));
  expect(steps).toContainEqual(expect.stringContaining('add a trusted publisher to'));
  // A Laravel package publishes nothing to npm
  const laravel = laravelPackage.setup.nextSteps(answers, {
    results: [],
    state: { ...PACKAGE_STATE, releaseApp: true },
  });
  expect(laravel.join('\n')).not.toContain('npm');
});

test('reads what releases need from the folder', async (t) => {
  const root = await folder(
    t,
    {
      'composer.json': JSON.stringify({ name: 'acme/lib', version: '1.0.0' }),
      'package.json': JSON.stringify({
        name: '@acme/lib',
        workspaces: ['a'],
        repository: { url: 'git+https://github.com/acme/other.git' },
      }),
      '.github/workflows/publish.yml': 'on:\n  release:\n    types: [published]\n',
      '.github/workflows/datalogix.yml': 'on: push\n',
    },
    'release-',
  );
  expect(await inspectRelease(root)).toStrictEqual({
    composerVersion: '1.0.0',
    workspaces: true,
    npmName: '@acme/lib',
    repositoryUrl: 'git+https://github.com/acme/other.git',
    publishingWorkflows: ['publish.yml'],
  });
});

test('reports what releases lack: the permissions, the App, and what the folder says', async () => {
  const workflow = (await renderPackageWorkflow('', 'main', { release: true, stack: 'js' })).replace(
    '  id-token: write\n',
    '',
  );
  const items = await jsPackage.evaluate({
    ...PACKAGE_STATE,
    repo: { full_name: 'datalogix/lib', default_branch: 'main' },
    canProtect: true,
    workflow,
    current: answersOf(workflow),
    workspaces: true,
    repositoryUrl: 'git+https://github.com/acme/other.git',
    publishingWorkflows: ['publish.yml'],
  });
  const titles = (level) => items.filter((item) => item.level === level).map((item) => item.title);
  expect(titles('error')).toContainEqual(expect.stringContaining('The workflow file lacks id-token: write'));
  expect(titles('error')).toContainEqual(expect.stringContaining('No release GitHub App'));
  expect(titles('warn')).toContainEqual(expect.stringContaining('workspaces'));
  expect(titles('warn')).toContainEqual(expect.stringContaining("package.json's repository"));
  expect(titles('warn')).toContainEqual(expect.stringContaining('publish.yml also publishes'));

  // A Laravel package with the App: only composer.json's version
  const laravelWorkflow = await renderPackageWorkflow('', 'main', { release: true, stack: 'laravel' });
  const laravel = await laravelPackage.evaluate({
    ...PACKAGE_STATE,
    repo: { full_name: 'datalogix/lib', default_branch: 'main' },
    canProtect: true,
    releaseApp: true,
    workflow: laravelWorkflow,
    current: answersOf(laravelWorkflow),
    composerVersion: '1.0.0',
  });
  expect(laravel.filter((item) => item.level === 'error').map((item) => item.title)).not.toContainEqual(
    expect.stringContaining('release'),
  );
  expect(laravel.map((item) => item.title)).toContainEqual(expect.stringContaining('composer.json sets version 1.0.0'));

  // Releases off: nothing about them
  const off = await laravelPackage.evaluate({ ...PACKAGE_STATE, canProtect: true, current: answersOf('') });
  expect(off.map((item) => item.title).join('\n')).not.toContain('release GitHub App');
});

test('reads the release App and the npm token in setup or with releases on', async () => {
  const github = fakeGitHub({
    hasRepositorySecret: async (name) => name === 'NPM_TOKEN',
    hasOrganizationSecret: async (name) => name.startsWith('RELEASE_APP_'),
    // What setup also reads for the Claude layers
    labels: async () => [],
    claudeApp: async () => 'all',
  });
  const read = (options) => laravelPackage.read(github, (_what, promise) => promise, options);
  expect(await read({ claude: true })).toMatchObject({ releaseApp: true, npmToken: true });
  expect(await read({ current: { release: true } })).toMatchObject({ releaseApp: true, npmToken: true });
  expect(await read({ current: { release: false } })).not.toHaveProperty('releaseApp');
});
