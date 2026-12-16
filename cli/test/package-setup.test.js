import { expect, test, vi } from 'vitest';
import * as clack from '@clack/prompts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { packageAnswers, renderPackageWorkflow, workflowAnswers } from '../kinds/package/workflow.js';
import { packageRoot } from '../lib/project.js';
import { rulesetBody } from '../lib/ruleset.js';
import { NO_TESTS } from '../lib/tools.js';
import { collectState } from '../lib/state.js';
import {
  eventTypes,
  grantedPermissions,
  hasJob,
  jobPermissions,
  parseInputs,
  triggerEvents,
  WORKFLOW_PATH,
} from '../lib/workflow-file.js';
import { detectStack } from '../stacks/index.js';
import jsPackage from '../stacks/js/package.js';
import laravelPackage from '../stacks/laravel/package.js';
import phpPackage from '../stacks/php/package.js';
import { byTitle, fakeGitHub, folder, PACKAGE_STATE, runResults, tempRoot } from './helpers.js';

// Quiet progress bars: the tests read the results, not the terminal
vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal()),
  progress: () => ({ start() {}, message() {}, advance() {}, stop() {} }),
  confirm: vi.fn(async () => true),
  multiselect: vi.fn(),
}));

const { setup } = laravelPackage;

test('writes the package workflow file and the code owners, and stores the Codecov token', async (t) => {
  const root = await tempRoot(t, 'package-');
  const state = { ...PACKAGE_STATE, defaultBranch: 'master' };
  const github = fakeGitHub();
  const answers = { repository: 'datalogix/package', codecovToken: ' token ', solo: true, codeOwners: '@ana' };

  const results = await runResults(setup.tasks(answers, { github, root, state }));
  expect(results.map((result) => [result.title, result.detail])).toStrictEqual([
    ['Workflow file .github/workflows/datalogix.yml', 'created'],
    ['Code owners .github/CODEOWNERS', 'created'],
    ['Codecov token', 'stored as a repository secret'],
  ]);
  const workflow = await readFile(join(root, WORKFLOW_PATH), 'utf8');
  expect(workflow).toContain('uses: datalogix/workflows/.github/workflows/package.yml@v2');
  expect(workflow).toContain('branches: [master]');
  expect(github.calls).toStrictEqual([['secret', 'CODECOV_TOKEN', 'token']]);

  const steps = setup.nextSteps(answers, { results, state });
  // No ruleset: the default branch takes a push
  expect(steps[0]).toMatch(/^Commit and push:/);
  expect(steps[0]).toContain('git add .github/workflows/datalogix.yml .github/CODEOWNERS && git commit');
  expect(steps.at(-1)).toContain('protect --solo');

  // Run again: nothing left to change (a token of spaces is no token)
  const again = {
    ...state,
    workflow,
    codeOwnersFile: await readFile(join(root, '.github/CODEOWNERS'), 'utf8'),
  };
  const quiet = fakeGitHub();
  const rerun = await runResults(
    setup.tasks({ ...answers, codecovToken: '  ' }, { github: quiet, root, state: again }),
  );
  expect(byTitle(rerun)).toStrictEqual({
    'Workflow file .github/workflows/datalogix.yml': 'unchanged',
    'Code owners .github/CODEOWNERS': 'unchanged',
  });
  expect(quiet.calls).toStrictEqual([]);
  expect(await setup.warnings(answers, { state: again })).toStrictEqual([]);
});

test('asks for the code owners only of a team, and writes no CODEOWNERS without them', async (t) => {
  const step = setup.steps().find((candidate) => candidate.id === 'codeOwners');
  expect(step.when({ solo: true }, { flags: {} })).toBe(false);
  expect(step.when({ solo: false }, { flags: {} })).toBe(true);
  // The flag still writes the file of one maintainer
  expect(step.when({ solo: true }, { flags: { 'code-owners': '@ana' } })).toBe(true);

  const root = await tempRoot(t, 'package-');
  const answers = { repository: 'datalogix/package', solo: true };
  const results = await runResults(setup.tasks(answers, { github: fakeGitHub(), root, state: PACKAGE_STATE }));
  expect(results.map((result) => result.title)).toStrictEqual(['Workflow file .github/workflows/datalogix.yml']);
});

test('asks for the Codecov token only when the package uploads coverage and cannot read one', () => {
  const step = setup.steps().find((candidate) => candidate.id === 'codecovToken');
  expect(step.when({}, { state: { codecovToken: true } })).toBe(false);
  expect(step.when({}, { state: { codecovToken: false } })).toBe(true);
  // Nothing to upload without coverage or without tests
  for (const input of ['coverage: false', 'tests: false']) {
    const current = packageAnswers(parseInputs(`jobs:\n  pipeline:\n    with:\n      ${input}\n`));
    expect(step.when({}, { state: { codecovToken: false, current } })).toBe(false);
  }
  // Asked after the test suite question, which may turn it off
  const ids = setup.steps().map((candidate) => candidate.id);
  expect(ids.indexOf('codecovToken')).toBeGreaterThan(ids.indexOf('testRun'));
  expect(step.when({ testRun: NO_TESTS }, { state: { codecovToken: false } })).toBe(false);
  // A test command answered now replaces the file's none
  const none = { codecovToken: false, current: { testCommand: NO_TESTS } };
  expect(step.when({ testRun: 'other' }, { state: none })).toBe(true);
  expect(step.when({}, { state: none })).toBe(false);
});

test('tells to protect the package only without a ruleset, or when it differs from the solo answer', () => {
  const protect = (answers, ruleset) =>
    setup
      .nextSteps(answers, { results: [], state: { ...PACKAGE_STATE, ruleset } })
      .filter((step) => step.includes('workflows#v2 protect'));
  const checks = ['pipeline / tests / all-checks'];

  expect(protect({ solo: true }, null)).toStrictEqual([
    expect.stringMatching(/^After the first pull request shows its checks, protect the default branch:/),
  ]);
  expect(protect({ solo: true }, rulesetBody(checks))).toStrictEqual([]);
  expect(protect({ solo: false }, rulesetBody(checks, { codeOwners: true }))).toStrictEqual([]);
  expect(protect({ solo: false }, rulesetBody(checks))).toStrictEqual([
    expect.stringContaining('Run protect again: the ruleset does not require code owner approval yet'),
  ]);
  expect(protect({ solo: true }, rulesetBody(checks, { codeOwners: true }))).toStrictEqual([
    expect.stringContaining('requires code owner approval, but you work alone'),
  ]);
});

test('tells what check reports about the ruleset: a check of tests turned off, older approvals kept', () => {
  const protect = (ruleset, current = null) =>
    setup
      .nextSteps({ solo: false }, { results: [], state: { ...PACKAGE_STATE, current, ruleset } })
      .find((step) => step.includes('Run protect again'));
  const checks = ['pipeline / tests / all-checks'];
  expect(protect(rulesetBody(checks, { codeOwners: true }), { tests: false })).toContain(
    'still requires pipeline / tests / all-checks, which no longer runs',
  );
  const kept = rulesetBody(checks, { codeOwners: true });
  Object.assign(kept.rules.find((rule) => rule.type === 'pull_request').parameters, {
    dismiss_stale_reviews_on_push: false,
    require_last_push_approval: false,
  });
  expect(protect(kept)).toContain('keeps code owner approvals of older commits');
  expect(protect({ ...rulesetBody(checks, { codeOwners: true }), enforcement: 'evaluate' })).toContain(
    'is evaluate, so nothing is enforced',
  );
});

test('suggests the solo answer the ruleset implies, with what it means for a package', async () => {
  const step = setup.steps().find((candidate) => candidate.id === 'solo');
  const asked = async (ruleset) => {
    clack.confirm.mockClear();
    await step.ask({ header: '', ctx: { state: { ...PACKAGE_STATE, ruleset } } });
    return clack.confirm.mock.calls[0][0];
  };
  const checks = ['pipeline / tests / all-checks'];
  expect((await asked(null)).initialValue).toBe(true);
  expect((await asked(rulesetBody(checks))).initialValue).toBe(true);
  // A team's ruleset: Enter keeps the code owners
  expect((await asked(rulesetBody(checks, { codeOwners: true }))).initialValue).toBe(false);
  expect((await asked(null)).message).toContain('Changes to .github/ need no code owner approval');
  expect((await asked(null)).message).not.toContain('count as your approval');
});

test('tells to open a pull request on a protected branch', () => {
  const state = { ...PACKAGE_STATE, ruleset: rulesetBody(['pipeline / tests / all-checks']) };
  const results = [{ id: 'workflowFile', ok: true, detail: 'created' }];
  const steps = setup.nextSteps({ solo: false }, { results, state });
  expect(steps[0]).toContain('gh pr create --fill');
  expect(steps.at(-1)).toContain('protect --no-solo');
});

const workflowTask = (root, state) =>
  setup.tasks({ codeOwners: '@ana' }, { github: fakeGitHub(), root, state }).find((task) => task.id === 'workflowFile');

test('leaves a CRLF workflow file with the same content unchanged', async (t) => {
  const root = await tempRoot(t, 'package-');
  const workflow = (await renderPackageWorkflow('', 'main')).replace(/\n/g, '\r\n');
  expect(await workflowTask(root, { ...PACKAGE_STATE, workflow }).run()).toBe('unchanged');
});

test('writes the workflow file back with the CRLF line ends it had', async (t) => {
  const root = await tempRoot(t, 'package-');
  // Written on another default branch: setup changes its push branches
  const workflow = (await renderPackageWorkflow('', 'master')).replace(/\n/g, '\r\n');
  expect(await workflowTask(root, { ...PACKAGE_STATE, workflow }).run()).toBe('updated');
  const written = await readFile(join(root, WORKFLOW_PATH), 'utf8');
  expect(written).toContain('branches: [main]\r\n');
  expect(written).not.toMatch(/[^\r]\n/);
});

test('reads only what a package needs from GitHub', async (t) => {
  const root = await folder(t, { 'composer.json': JSON.stringify({ require: { 'illuminate/support': '^12.0' } }) });
  const detected = await detectStack(root);
  const read = async (secrets) =>
    collectState(
      fakeGitHub({
        repo: async () => ({ default_branch: 'main' }),
        rulesets: async () => [],
        login: async () => 'ana',
        ...secrets,
      }),
      root,
      { detected },
    );

  // The fake fails on anything else: the labels, environments and Claude token of an app are not read, nor those of
  // the Claude layers when they are off and setup does not ask (their empty values stay)
  // The organization's secret is read only when the repository has none
  const organizationReads = [];
  const organizationSecret = async (name) => (organizationReads.push(name), false);
  const state = await read({
    hasRepositorySecret: async (name) => name === 'CODECOV_TOKEN',
    hasOrganizationSecret: organizationSecret,
  });
  expect(state.codecovToken).toBe(true);
  expect(state.labels).toStrictEqual([]);
  expect(state.claudeToken).toStrictEqual({ repository: false, organization: false });
  expect(organizationReads).toStrictEqual([]);
  const neither = await read({ hasRepositorySecret: async () => false, hasOrganizationSecret: organizationSecret });
  expect(neither.codecovToken).toBe(false);
  expect(organizationReads).toStrictEqual(['CODECOV_TOKEN']);

  // An organization secret works too; one that cannot be read counts as missing
  const organization = await read({
    hasRepositorySecret: async () => false,
    hasOrganizationSecret: async (name) => name === 'CODECOV_TOKEN',
  });
  expect(organization.codecovToken).toBe(true);
  const unreadable = await read({
    hasRepositorySecret: async () => false,
    hasOrganizationSecret: async () => {
      throw new Error('HTTP 403');
    },
  });
  expect(unreadable.codecovToken).toBe(false);
});

test('writes stack: js for a JavaScript library, and asks for no Codecov token', async (t) => {
  const root = await tempRoot(t, 'package-');
  const answers = { repository: 'datalogix/lib', solo: true, codeOwners: '@ana' };
  const results = await runResults(
    jsPackage.setup.tasks(answers, { github: fakeGitHub(), root, state: PACKAGE_STATE }),
  );
  expect(results.every((result) => result.ok)).toBe(true);
  const workflow = await readFile(join(root, WORKFLOW_PATH), 'utf8');
  expect(parseInputs(workflow)).toMatchObject({ stack: 'js' });
  expect(packageAnswers(parseInputs(workflow)).stack).toBe('js');

  // Its questions: no Codecov token and no Laravel lint or test tools, only ESLint, Prettier and Stylelint
  const ids = jsPackage.setup.steps().map((step) => step.id);
  expect(ids).toStrictEqual([
    'repository',
    'typecheck',
    'jsLint',
    'apiCheck',
    'drafts',
    'codecovToken',
    'layers',
    'release',
    'releaseAppClientId',
    'releaseAppKey',
    'npmToken',
    'language',
    'claudeToken',
    'solo',
    'codeOwners',
  ]);
  const codecov = jsPackage.setup.steps().find((step) => step.id === 'codecovToken');
  expect(codecov.when({}, { state: { codecovToken: false } })).toBe(false);
  const items = await jsPackage.evaluate({
    ...PACKAGE_STATE,
    workflow,
    current: packageAnswers(parseInputs(workflow)),
  });
  expect(items.map((item) => item.title)).not.toContainEqual(expect.stringContaining('CODECOV_TOKEN'));
});

test('writes stack: php for a PHP package, with the lint and test tools and the Codecov token of a Laravel one', async (t) => {
  const root = await tempRoot(t, 'package-');
  const answers = { repository: 'datalogix/lib', solo: true, codeOwners: '@ana' };
  const results = await runResults(
    phpPackage.setup.tasks(answers, { github: fakeGitHub(), root, state: PACKAGE_STATE }),
  );
  expect(results.every((result) => result.ok)).toBe(true);
  const workflow = await readFile(join(root, WORKFLOW_PATH), 'utf8');
  expect(parseInputs(workflow)).toMatchObject({ stack: 'php' });
  expect(packageAnswers(parseInputs(workflow)).stack).toBe('php');

  // The same questions as a Laravel package, but the databases: the tests of a PHP package run on SQLite
  const ids = (kind) => kind.setup.steps().map((step) => step.id);
  expect(ids(phpPackage)).toStrictEqual(ids(laravelPackage).filter((id) => id !== 'databases'));
  const codecov = phpPackage.setup.steps().find((step) => step.id === 'codecovToken');
  expect(codecov.when({}, { state: { ...PACKAGE_STATE, codecovToken: false } })).toBe(true);
});

test('writes no stack input for a Laravel package, and keeps the one of the file when not given', async () => {
  expect(parseInputs(await renderPackageWorkflow('', 'main', { stack: 'laravel' })).stack).toBe(undefined);
  const js = await renderPackageWorkflow('', 'main', { stack: 'js' });
  expect(parseInputs(await renderPackageWorkflow(js, 'main', {})).stack).toBe('js');
  // Written once, in front of the other inputs
  expect(parseInputs(await renderPackageWorkflow(js, 'main', { stack: 'js' })).stack).toBe('js');
});

test('asks a Laravel package for the databases of its tests, starting from the workflow file, and writes a server', async () => {
  const step = setup.steps().find((candidate) => candidate.id === 'databases');
  expect(step.flag).toBe('database');
  expect(step.validate('sqlite, MySQL,postgres')).toBe(undefined);
  expect(step.validate('none')).toBe(undefined);
  expect(step.validate('sqlite,oracle')).toBe('use sqlite, postgres, mysql, mariadb separated by commas');
  expect(step.validate(' , ')).toBe('use sqlite, postgres, mysql, mariadb separated by commas');
  expect(step.parse('sqlite, MySQL,mysql, postgres')).toStrictEqual(['sqlite', 'mysql', 'postgres']);
  expect(step.parse('none')).toStrictEqual(['sqlite']);

  const asked = [];
  vi.mocked(clack.multiselect).mockImplementation(async (options) => {
    asked.push(options);
    return options.initialValues;
  });
  const ask = (current) => step.ask({ header: '', answers: {}, ctx: { state: { current } } });
  expect(await ask(packageAnswers({}))).toStrictEqual(['sqlite']);
  expect(await ask({ databases: ['sqlite', 'mysql'] })).toStrictEqual(['sqlite', 'mysql']);
  // A value the workflow rejects is not offered
  expect(await ask({ databases: ['oracle'] })).toStrictEqual(['sqlite']);
  expect(asked[0].options.map((option) => option.value)).toStrictEqual(['sqlite', 'postgres', 'mysql', 'mariadb']);
  // The multiselect answers in the order of its options: the file's order stays, as the first database gets the
  // coverage report, and a new one goes last
  vi.mocked(clack.multiselect).mockImplementation(async () => ['sqlite', 'postgres', 'mysql']);
  expect(await ask({ databases: ['mysql', 'sqlite'] })).toStrictEqual(['mysql', 'sqlite', 'postgres']);

  // Not asked when the tests are off, nor for a value setup cannot read, unless --database replaces it
  const applies = (current, flags = {}) => step.when({}, { state: { current }, flags });
  expect(applies(packageAnswers({}))).toBe(true);
  expect(applies({ ...packageAnswers({}), tests: false })).toBe(false);
  expect(step.when({ testRun: 'none' }, { state: { current: packageAnswers({}) } })).toBe(false);
  const unreadable = packageAnswers({ database: '${{ vars.TEST_DATABASES }}' });
  expect(unreadable.databases).toBe(null);
  expect(applies(unreadable)).toBe(false);
  expect(applies(unreadable, { database: 'mysql' })).toBe(true);

  const written = await renderPackageWorkflow('', 'main', { databases: ['sqlite', 'mysql', 'postgres'] });
  expect(parseInputs(written).database).toBe(`'["sqlite", "mysql", "postgres"]'`);
  expect(packageAnswers(parseInputs(written)).databases).toStrictEqual(['sqlite', 'mysql', 'postgres']);
  // SQLite only is the default, so it is not written; an unanswered question keeps what the file has
  expect(parseInputs(await renderPackageWorkflow(written, 'main', { databases: ['sqlite'] })).database).toBe(undefined);
  expect(parseInputs(await renderPackageWorkflow(written, 'main', {})).database).toBe(
    `'["sqlite", "mysql", "postgres"]'`,
  );
  expect(parseInputs(await renderPackageWorkflow(written, 'main', { databases: ['mariadb'] })).database).toBe(
    `'["mariadb"]'`,
  );

  // Setup says what it keeps or drops of the file, and when --database has no question to answer
  const warn = (current, answers = {}, flags = {}) =>
    setup.warnings(answers, { state: { ...PACKAGE_STATE, defaultBranch: 'main', current }, flags });
  expect(await warn(unreadable)).toContain(
    'database is kept as written: setup reads only a JSON list of sqlite, postgres, mysql, mariadb',
  );
  expect(await warn({ databases: ['mysql', 'sqlsrv'] }, { databases: ['mysql'] })).toContain(
    'database drops sqlsrv: use sqlite, postgres, mysql, mariadb',
  );
  expect(await warn(packageAnswers({}), {}, { database: 'mysql' })).toContain(
    '--database is ignored: it lists the databases of a Laravel package whose tests run',
  );
  expect(await warn(packageAnswers({}), { databases: ['mysql'] }, { database: 'mysql' })).not.toContain(
    '--database is ignored: it lists the databases of a Laravel package whose tests run',
  );
});

// The layers live in the claude job (package-claude.yml), apart from the tests: a file without it is the old one
const ALL_ON = { claude: true, review: true, securityReview: true, riskGate: true };
const answersOf = (workflow) => workflowAnswers(parseInputs(workflow), workflow);

test('writes the claude job only with a layer on, and the old minimal file without one', async () => {
  // Off by default: the file is examples/package.yml, with contents: read and no claude job
  const off = await renderPackageWorkflow('', 'main', { claude: false, review: false, securityReview: false });
  const minimal = await readFile(join(packageRoot, 'examples', 'package.yml'), 'utf8');
  expect(off).toBe(minimal);
  expect(parseInputs(off)).toStrictEqual({});

  // Every layer on, with the defaults: exactly examples/package-claude.yml
  const all = await renderPackageWorkflow('', 'main', ALL_ON);
  expect(all).toBe(await readFile(join(packageRoot, 'examples', 'package-claude.yml'), 'utf8'));
  // The tests keep contents: read; only the claude job asks for more
  expect(grantedPermissions(all)).toStrictEqual({ contents: 'read' });
  expect(jobPermissions(all, 'claude')).toMatchObject({ contents: 'write', 'id-token': 'write' });
  expect(answersOf(all)).toMatchObject({ claude: true, review: true, securityReview: true, riskGate: true });

  const on = await renderPackageWorkflow('', 'main', {
    stack: 'php',
    claude: true,
    review: false,
    securityReview: true,
    language: 'en',
  });
  // The stack goes to both jobs; the layers and the language only to the claude job
  expect(parseInputs(on)).toStrictEqual({ stack: 'php' });
  expect(parseInputs(on, 'claude')).toStrictEqual({
    'tests-result': '${{ needs.pipeline.result }}',
    stack: 'php',
    claude: 'true',
    'security-review': 'true',
    language: 'en',
  });
  expect(answersOf(on)).toMatchObject({ claude: true, review: false, securityReview: true, language: 'en' });

  // Turned off again: the claude job goes away; not asked (no layer answer): kept, with its other inputs
  const tuned = on.replace('      language: en', '      language: en\n      model: sonnet');
  expect(parseInputs(await renderPackageWorkflow(tuned, 'main', { claude: true }), 'claude')).toMatchObject({
    claude: 'true',
    model: 'sonnet',
  });
  const removed = await renderPackageWorkflow(tuned, 'main', { claude: false, securityReview: false });
  expect(hasJob(removed, 'claude')).toBe(false);
  expect(removed).not.toContain('issue_comment');
  expect(await renderPackageWorkflow(tuned, 'main', {})).toBe(tuned);

  // The pipeline job's inputs are untouched by the claude job
  const withTools = await renderPackageWorkflow(all, 'main', { apiCheck: true });
  expect(parseInputs(withTools)).toStrictEqual({ 'api-check': 'true' });
  expect(hasJob(withTools, 'claude')).toBe(true);
});

test('writes only the events of the layers that are on', async () => {
  const eventsOf = async (answers, existing = '') =>
    triggerEvents(await renderPackageWorkflow(existing, 'main', answers));
  const base = ['pull_request', 'push', 'merge_group', 'workflow_dispatch'];

  // The reviews run on pull requests only; ready_for_review gets a draft its code review once it is ready
  const reviews = await renderPackageWorkflow('', 'main', { review: true, securityReview: true });
  expect(triggerEvents(reviews)).toStrictEqual(base);
  expect(eventTypes(reviews, 'pull_request')).toContain('ready_for_review');
  // The risk gate also counts reviews; @claude needs the issues and comments
  expect(await eventsOf({ riskGate: true })).toStrictEqual(['pull_request_review', ...base]);
  expect(await eventsOf({ claude: true })).toStrictEqual([
    'issues',
    'issue_comment',
    'pull_request_review_comment',
    'pull_request_review',
    ...base,
  ]);

  // Not asked: the events of the layers the existing claude job turns on
  expect(await eventsOf({}, reviews)).toStrictEqual(base);
  // Turned on later: its events come back
  expect(await eventsOf({ claude: true, review: true }, reviews)).toContain('issue_comment');
});

test('writes fix-ci only when it is off with claude on, and offers it among the layers', async () => {
  const claudeInputs = async (answers) => parseInputs(await renderPackageWorkflow('', 'main', answers), 'claude');

  // On by default in package-claude.yml: nothing is written
  expect(await claudeInputs({ claude: true, fixCi: true })).not.toHaveProperty('fix-ci');
  expect(await claudeInputs({ claude: true })).not.toHaveProperty('fix-ci');
  const off = await renderPackageWorkflow('', 'main', { claude: true, fixCi: false });
  expect(parseInputs(off, 'claude')).toMatchObject({ claude: 'true', 'fix-ci': 'false' });
  expect(answersOf(off)).toMatchObject({ claude: true, fixCi: false });
  // Without claude it has no effect, so it is not written
  expect(await claudeInputs({ review: true, fixCi: false })).not.toHaveProperty('fix-ci');
  // Turned on again: the line goes away
  expect(
    parseInputs(await renderPackageWorkflow(off, 'main', { claude: true, fixCi: true }), 'claude'),
  ).not.toHaveProperty('fix-ci');

  const layers = setup.steps().find((step) => step.id === 'layers');
  expect(layers.validate('claude,fix-ci,review')).toBeUndefined();
  expect(layers.validate('claude,fixci')).toContain('fix-ci');
  const answers = { layers: layers.parse('claude,review') };
  await layers.then(answers);
  expect(answers).toMatchObject({ claude: true, review: true, fixCi: false });
});

test('asks the language and the Claude token with a Claude layer on, and reads what they need', async () => {
  const steps = setup.steps();
  const language = steps.find((step) => step.id === 'language');
  const token = steps.find((step) => step.id === 'claudeToken');
  const state = { ...PACKAGE_STATE };
  expect(language.when({ claude: false, review: false, securityReview: false }, { state })).toBe(false);
  expect(token.when({ review: true }, { state })).toBe(true);
  // The organization's token is enough
  expect(
    token.when({ review: true }, { state: { ...state, claudeToken: { repository: false, organization: true } } }),
  ).toBe(false);

  // The security review and the risk gate are required checks of the claude job, only when on
  expect(laravelPackage.requiredChecks({ current: packageAnswers({}) })).toStrictEqual([
    'pipeline / tests / all-checks',
  ]);
  expect(
    laravelPackage.requiredChecks({ current: answersOf(await renderPackageWorkflow('', 'main', ALL_ON)) }),
  ).toStrictEqual(['pipeline / tests / all-checks', 'claude / security / security', 'claude / gate / gate']);

  // Setup reads the labels, the Claude token and the App; so does check when a layer is on
  const github = fakeGitHub({
    hasRepositorySecret: async () => false,
    hasOrganizationSecret: async (name) => name === 'CLAUDE_CODE_OAUTH_TOKEN',
    labels: async () => [{ name: 'claude', description: 'Claude implementa e abre um pull request' }],
    claudeApp: async () => 'selected',
  });
  const read = (github_, options) => laravelPackage.read(github_, (_what, promise) => promise, options);
  expect(await read(github, { claude: true })).toMatchObject({
    labels: ['claude'],
    claudeToken: { repository: false, organization: true },
    claudeApp: 'selected',
  });
  expect(await read(github, { current: packageAnswers({}, { review: 'true' }) })).toMatchObject({ labels: ['claude'] });
});

test('creates the labels of the layers that are on, stores the token and checks them', async (t) => {
  const root = await tempRoot(t, 'package-');
  const created = [];
  const github = fakeGitHub({
    createLabel: async (name) => created.push(name),
    setSecret: async () => {},
  });
  const answers = { repository: 'datalogix/lib', solo: true, claude: true, review: true, claudeToken: 'token' };
  const results = await runResults(laravelPackage.setup.tasks(answers, { github, root, state: PACKAGE_STATE }));
  expect(results.every((result) => result.ok)).toBe(true);
  expect(created.sort()).toStrictEqual(['claude', 'claude-plan', 'no-review']);
  expect(byTitle(results)['Claude token']).toBe('stored as a repository secret');

  // Off: no labels, no token
  const off = laravelPackage.setup.tasks(
    { repository: 'datalogix/lib', solo: true },
    { github, root, state: PACKAGE_STATE },
  );
  expect(off.map((task) => task.title)).not.toContain('Labels');

  // check: the token and the App are errors only with a layer on
  const workflow = await readFile(join(root, WORKFLOW_PATH), 'utf8');
  const titles = async (current) =>
    (await laravelPackage.evaluate({ ...PACKAGE_STATE, workflow, current })).map((item) => item.title);
  expect(await titles(answersOf(workflow))).toContainEqual(
    expect.stringContaining('Missing labels: claude, claude-plan, no-review'),
  );
  expect(await titles(answersOf(workflow))).toContainEqual(
    expect.stringContaining('CLAUDE_CODE_OAUTH_TOKEN is not available'),
  );
  expect(await titles(packageAnswers({}))).not.toContainEqual(expect.stringContaining('CLAUDE_CODE_OAUTH_TOKEN'));
});

test('turns the risk gate on as a layer that needs no Claude, counting a solo author as one approval', async () => {
  const gate = await renderPackageWorkflow('', 'main', { riskGate: true, solo: true });
  expect(parseInputs(gate)).toStrictEqual({});
  expect(parseInputs(gate, 'claude')).toStrictEqual({
    'tests-result': '${{ needs.pipeline.result }}',
    'risk-gate': 'true',
    'count-author': 'true',
  });
  // A team: the author does not count
  expect(parseInputs(await renderPackageWorkflow('', 'main', { riskGate: true, solo: false }), 'claude')).toStrictEqual(
    {
      'tests-result': '${{ needs.pipeline.result }}',
      'risk-gate': 'true',
    },
  );

  const current = answersOf(gate);
  expect(current.riskGate).toBe(true);
  expect(laravelPackage.requiredChecks({ current })).toStrictEqual([
    'pipeline / tests / all-checks',
    'claude / gate / gate',
  ]);
  // No Claude token or language for the risk gate alone
  const steps = setup.steps();
  const state = { ...PACKAGE_STATE };
  expect(steps.find((step) => step.id === 'claudeToken').when({ riskGate: true }, { state })).toBe(false);
  expect(steps.find((step) => step.id === 'language').when({ riskGate: true }, { state })).toBe(false);
});

test('writes drafts only when off, and keeps it when the question is not asked', async () => {
  const off = await renderPackageWorkflow('', 'main', { drafts: false });
  expect(parseInputs(off)).toStrictEqual({ drafts: 'false' });
  expect(packageAnswers(parseInputs(off)).drafts).toBe(false);
  expect(parseInputs(await renderPackageWorkflow(off, 'main', {}))).toStrictEqual({ drafts: 'false' });
  // On is package.yml's default: turned on again, the line goes away
  expect(parseInputs(await renderPackageWorkflow(off, 'main', { drafts: true }))).toStrictEqual({});

  const step = laravelPackage.setup.steps().find((candidate) => candidate.id === 'drafts');
  expect(step.flag).toBe('drafts');
  // On for a new package; the file's answer otherwise
  const suggested = async (current) => {
    clack.confirm.mockClear();
    await step.ask({ header: '', ctx: { state: { ...PACKAGE_STATE, current } } });
    return clack.confirm.mock.calls[0][0].initialValue;
  };
  expect(await suggested(null)).toBe(true);
  expect(await suggested({ drafts: false })).toBe(false);
});

test('writes api-check only when on, and keeps it when the question is not asked', async () => {
  const on = await renderPackageWorkflow('', 'main', { apiCheck: true });
  expect(parseInputs(on)).toStrictEqual({ 'api-check': 'true' });
  expect(packageAnswers(parseInputs(on)).apiCheck).toBe(true);
  expect(parseInputs(await renderPackageWorkflow(on, 'main', {}))).toStrictEqual({ 'api-check': 'true' });
  expect(parseInputs(await renderPackageWorkflow(on, 'main', { apiCheck: false }))).toStrictEqual({});
  // The question says what each stack checks
  const step = (kind) => kind.setup.steps().find((candidate) => candidate.id === 'apiCheck');
  expect(step(laravelPackage).flag).toBe('api-check');
  expect(step(jsPackage).flag).toBe('api-check');

  // Suggested on for a new Laravel or PHP package; the file's answer otherwise
  const suggested = async (kind, current) => {
    clack.confirm.mockClear();
    await step(kind).ask({ header: '', ctx: { state: { ...PACKAGE_STATE, current } } });
    return clack.confirm.mock.calls[0][0].initialValue;
  };
  expect(await suggested(laravelPackage, null)).toBe(true);
  expect(await suggested(phpPackage, null)).toBe(true);
  expect(await suggested(jsPackage, null)).toBe(false);
  expect(await suggested(laravelPackage, packageAnswers({}))).toBe(false);
  expect(await suggested(jsPackage, packageAnswers({ 'api-check': 'true' }))).toBe(true);
});

test('writes js: false only when the package.json scripts are declined, and keeps it when not asked', async () => {
  const off = await renderPackageWorkflow('', 'main', { js: false });
  expect(parseInputs(off)).toStrictEqual({ js: 'false' });
  expect(packageAnswers(parseInputs(off)).js).toBe(false);
  expect(parseInputs(await renderPackageWorkflow(off, 'main', {}))).toStrictEqual({ js: 'false' });
  expect(parseInputs(await renderPackageWorkflow(off, 'main', { js: true }))).toStrictEqual({});
  expect(packageAnswers({}).js).toBeUndefined();
});

test('asks whether to run the package.json scripts of a PHP package that has some', async (t) => {
  const scripts = { test: 'vitest run', lint: 'eslint .', 'lint:fix': 'eslint . --fix' };
  const root = await folder(t, { 'package.json': JSON.stringify({ scripts }), 'composer.json': '{}' }, 'package-');
  for (const kind of [laravelPackage, phpPackage]) {
    expect((await kind.inspect(root)).nodeScripts).toStrictEqual(['lint', 'test']);
    const step = kind.setup.steps().find((candidate) => candidate.id === 'js');
    expect(step.flag).toBe('js');
    expect(step.when({}, { state: { ...PACKAGE_STATE, nodeScripts: ['lint', 'test'] } })).toBe(true);
    expect(step.when({}, { state: { ...PACKAGE_STATE, nodeScripts: [] } })).toBe(false);
  }
  // A JavaScript library runs its scripts anyway
  expect(jsPackage.setup.steps().map((candidate) => candidate.id)).not.toContain('js');
});

test('reports a layer that is on when the workflow file lacks its events or permissions', async () => {
  const errors = async (workflow) =>
    (await laravelPackage.evaluate({ ...PACKAGE_STATE, workflow, current: answersOf(workflow) }))
      .filter((item) => item.level === 'error')
      .map((item) => item.title);
  // The file setup writes has what every layer needs: the events, and the claude job's own permissions
  expect(await errors(await renderPackageWorkflow('', 'main', ALL_ON))).not.toContainEqual(
    expect.stringContaining('lacks'),
  );

  // A claude job added by hand to the old file: no events of its own, and no permissions beyond the workflow's
  const old = [
    'name: datalogix',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  pipeline:',
    '    uses: datalogix/workflows/.github/workflows/package.yml@v2',
    '    secrets: inherit',
    '  claude:',
    '    needs: pipeline',
    '    uses: datalogix/workflows/.github/workflows/package-claude.yml@v2',
    '    secrets: inherit',
    '    with:',
    '      risk-gate: true',
    '      claude: true',
    '',
  ].join('\n');
  const found = await errors(old);
  expect(found).toContainEqual(
    expect.stringContaining(
      'turns on the risk gate but lacks the pull_request_review event, pull-requests: write, issues: write',
    ),
  );
  expect(found).toContainEqual(expect.stringContaining('turns on @claude but lacks the issues event'));
  expect(found).toContainEqual(expect.stringContaining('contents: write'));
});

test('warns when the code review is on or drafts off and pull_request lacks ready_for_review', async () => {
  const warnings = async (workflow) =>
    (await laravelPackage.evaluate({ ...PACKAGE_STATE, workflow, current: answersOf(workflow) }))
      .filter((item) => item.level === 'warn')
      .map((item) => item.title);
  const draft = expect.stringContaining('lacks the ready_for_review type');

  const reviews = await renderPackageWorkflow('', 'main', { review: true });
  expect(await warnings(reviews)).not.toContainEqual(draft);
  // GitHub's default types (opened, synchronize, reopened), or a list without it: a draft is never reviewed
  const defaults = reviews.replace(/^ {2}pull_request:\n {4}types: .*\n/m, '  pull_request:\n');
  expect(defaults).not.toContain('ready_for_review');
  expect(await warnings(defaults)).toContainEqual(draft);
  expect(await warnings(reviews.replace(', ready_for_review]', ']'))).toContainEqual(draft);
  // Only the code review skips drafts
  const security = await renderPackageWorkflow('', 'main', { securityReview: true });
  expect(await warnings(security.replace(', ready_for_review]', ']'))).not.toContainEqual(draft);

  // Tests that skip drafts also wait for ready_for_review, even without the code review
  // The file setup writes has it: package.yml's example lists no types
  const written = await renderPackageWorkflow('', 'main', { drafts: false });
  expect(eventTypes(written, 'pull_request')).toContain('ready_for_review');
  expect(await warnings(written)).not.toContainEqual(expect.stringContaining('ready_for_review type'));
  const noDrafts = written.replace(', ready_for_review]', ']');
  expect(await warnings(noDrafts)).toContainEqual(expect.stringContaining('the tests wait for its next push'));
  expect(await warnings(noDrafts.replace('reopened]', 'reopened, ready_for_review]'))).not.toContainEqual(
    expect.stringContaining('ready_for_review type'),
  );
});

test('writes typecheck and js-tests in a package only when off, and keeps them when not asked', async () => {
  const file = await renderPackageWorkflow('', 'main', { typecheck: false, jsTests: false });
  expect(parseInputs(file)).toStrictEqual({ typecheck: 'false', 'js-tests': 'false' });
  expect(packageAnswers(parseInputs(file))).toMatchObject({ typecheck: false, jsTests: false });
  expect(parseInputs(await renderPackageWorkflow(file, 'main', { typecheck: true }))).toStrictEqual({
    'js-tests': 'false',
  });
  expect(await renderPackageWorkflow(file)).toBe(file);
});

test('check warns about fix-security, security-approval-on and update-stacked when they have no effect', async () => {
  const titles = async (claudeInputs, state = {}) =>
    (await laravelPackage.evaluate({ ...PACKAGE_STATE, ...state, current: packageAnswers({}, claudeInputs) }))
      .filter((item) => item.level !== 'ok')
      .map((item) => item.title);

  // fix-security needs claude, the security review and the kept findings
  expect(await titles({ 'fix-security': 'true', review: 'true' })).toContainEqual(
    'fix-security is on, but without claude: true and the security review Claude never fixes a finding',
  );
  const fixing = { claude: 'true', 'security-review': 'true', 'fix-security': 'true' };
  expect(await titles(fixing)).not.toContainEqual(expect.stringContaining('fix-security'));
  expect(await titles({ ...fixing, 'security-keep-findings': 'false' })).toContainEqual(
    'fix-security is on, but without security-keep-findings Claude never fixes a finding',
  );

  // security-approval-on needs the security review and the risk gate
  expect(await titles({ 'security-review': 'true', 'security-approval-on': 'medium' })).toContainEqual(
    'security-approval-on is medium, but without the risk gate no approval is ever required for an open finding',
  );
  expect(
    await titles({ 'security-review': 'true', 'risk-gate': 'true', 'security-approval-on': 'medium' }),
  ).not.toContainEqual(expect.stringContaining('security-approval-on'));

  // update-stacked needs the release GitHub App, read for it
  expect(await titles({ review: 'true', 'update-stacked': 'true' })).toContainEqual(
    expect.stringContaining('update-stacked is on'),
  );
  expect(await titles({ review: 'true', 'update-stacked': 'true' }, { releaseApp: true })).not.toContainEqual(
    expect.stringContaining('update-stacked'),
  );
});

test('offers fix-security among the package layers, written only with claude, and warns without the security review', async () => {
  const layers = setup.steps().find((step) => step.id === 'layers');
  expect(layers.validate('claude,fix-security')).toBeUndefined();
  const answers = { layers: layers.parse('claude,fix-security') };
  await layers.then(answers);
  expect(answers).toMatchObject({ claude: true, fixSecurity: true, securityReview: false });

  const on = await renderPackageWorkflow('', 'main', { claude: true, securityReview: true, fixSecurity: true });
  expect(parseInputs(on, 'claude')).toMatchObject({ 'fix-security': 'true' });
  expect(answersOf(on)).toMatchObject({ fixSecurity: true });
  // Without claude it has no effect, so it is not written
  expect(
    parseInputs(await renderPackageWorkflow('', 'main', { review: true, fixSecurity: true }), 'claude'),
  ).not.toHaveProperty('fix-security');

  const warnings = await setup.warnings(answers, { state: { ...PACKAGE_STATE, defaultBranch: 'main' } });
  expect(warnings).toContain('fix-security is on, but without the security review Claude never fixes a finding');
});

test('check rejects an extra-instructions with a double quote in a package with Claude on', async () => {
  const errors = async (claudeInputs) =>
    (await laravelPackage.evaluate({ ...PACKAGE_STATE, current: packageAnswers({}, claudeInputs) }))
      .filter((item) => item.level === 'error')
      .map((item) => item.title);
  const title = 'extra-instructions has a double quote, which cuts the arguments of every Claude job';

  expect(await errors({ claude: 'true', 'extra-instructions': 'Prefer "Pest"' })).toContain(title);
  // With every Claude layer off, no Claude job runs
  expect(await errors({ 'extra-instructions': 'Prefer "Pest"' })).not.toContain(title);
});

test('check rejects a security-approval-on a package workflow does not accept', async () => {
  const items = await laravelPackage.evaluate({
    ...PACKAGE_STATE,
    current: packageAnswers({}, { 'security-review': 'true', 'risk-gate': 'true', 'security-approval-on': 'hihg' }),
  });
  expect(items.filter((item) => item.level === 'error').map((item) => item.title)).toContain(
    'security-approval-on is hihg, which the workflows reject, so the risk gate fails every pull request',
  );
});
