import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chooseStack, setup } from '../commands/setup.js';
import { answeredEnvironments, dropsProductionBranch, environmentsOf, PROJECT_CHECKS } from '../kinds/project/index.js';
import { hasSecret, loadRelayConfig, readSecret, registerSecret } from '../kinds/project/relay.js';
import { LABELS, labelsFor } from '../kinds/project/state.js';
import { projectAnswers, renderProjectWorkflow } from '../kinds/project/workflow.js';
import { rulesetBody } from '../lib/ruleset.js';
import { EMPTY_STATE } from '../lib/state.js';
import { askSteps } from '../lib/ui.js';
import { parseInputs } from '../lib/workflow-file.js';
import app from '../stacks/laravel/app.js';
import {
  APP_SERVICE_PROVIDER,
  APP_STATE,
  askedSteps,
  byTitle,
  environment,
  fakeGitHub,
  folder,
  onPlatform,
  RELAY as relay,
  runResults,
  tempRoot,
} from './helpers.js';

// What the prompts showed, and the answer a test gives them (or a function of the prompt that gives it)
const prompts = vi.hoisted(() => ({ stops: [], asked: [], answer: undefined }));
const reply = vi.hoisted(
  () => async (options) => (
    prompts.asked.push(options),
    typeof prompts.answer === 'function' ? prompts.answer(options) : prompts.answer
  ),
);

// Quiet spinners and progress bars: the tests read the results, not the terminal
vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal()),
  spinner: () => ({ start() {}, stop: (message) => prompts.stops.push(message), error() {}, message() {} }),
  confirm: reply,
  password: reply,
  select: reply,
  multiselect: reply,
  text: reply,
  progress: () => ({ start() {}, message() {}, advance() {}, stop() {} }),
  log: { info() {}, warn() {}, error() {}, success() {}, message() {} },
  note() {},
  outro() {},
  cancel() {},
}));

// The relay is read for real unless a test says what it answers; nothing is ever registered in it
vi.mock('../kinds/project/relay.js', async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    hasSecret: vi.fn(original.hasSecret),
    readSecret: vi.fn(original.readSecret),
    loadRelayConfig: vi.fn(original.loadRelayConfig),
    registerSecret: vi.fn(),
  };
});

// Each test starts with no prompt shown and the relay read for real
beforeEach(() => {
  Object.assign(prompts, { stops: [], asked: [], answer: undefined });
  vi.mocked(hasSecret).mockReset();
  vi.mocked(readSecret).mockReset();
  vi.mocked(loadRelayConfig).mockReset();
  vi.mocked(registerSecret).mockReset();
  // No test reaches the network: the health URLs take a probe, Forge and Cloud a fake fetch
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      throw new Error(`No network in tests: ${url}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const { steps: setupSteps, tasks: setupTasks, nextSteps, warnings: setupWarnings } = app.setup;

const SHA = { commit: { sha: 'a'.repeat(40) } };

// Every health URL answers 200, so the Health check URLs task never probes for real
const healthy = async () => 200;

const stepOf = (id) => setupSteps().find((step) => step.id === id);

/** The options the prompt of a step showed, asked with that state (over APP_STATE) and those answers. */
async function promptOf(id, { state = {}, answers = {} } = {}) {
  prompts.asked = [];
  await stepOf(id).ask({ header: '', answers, ctx: { state: { ...APP_STATE, ...state } } });
  return prompts.asked[0];
}

// Tasks and their results by id, what nextSteps reads; tasks without an id are found by title
const taskById = (tasks, id) => tasks.find((task) => task.id === id);
const idsOf = (tasks) => tasks.map((task) => task.id);
const done = (id, detail = 'created') => ({ id, ok: true, detail });
const failed = (id, detail) => ({ id, ok: false, detail });

/** The datalogix ruleset, protecting those refs. */
const rulesetWith = (include) => ({
  id: 7,
  name: 'datalogix',
  target: 'branch',
  enforcement: 'active',
  bypass_actors: [],
  rules: [{ type: 'deletion' }],
  conditions: { ref_name: { include, exclude: [] } },
});

// A project that deploys production from main and staging from develop
const branchAnswers = {
  repository: 'datalogix/app',
  deploy: 'forge',
  domain: 'app.example.com',
  staging: true,
  branches: true,
  developmentBranch: 'develop',
  productionBranch: 'main',
  stagingDomain: 'staging.app.example.com',
  healthPath: '/up',
  incidents: false,
  solo: true,
  codeOwners: '@ana',
};

// A project the workflows do not deploy
const noDeployAnswers = {
  repository: 'datalogix/app',
  deploy: 'none',
  incidents: false,
  solo: true,
  codeOwners: '@ana',
};

const PEM = '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n';

const branchesTask = (answers, context) => taskById(setupTasks(answers, context), 'branches');

// What is left by hand for an app on Linux, where setup can reach the relay
const leftByHand = (answers, extra = {}) =>
  nextSteps(
    { repository: 'datalogix/app', incidents: true, webhookSecret: '', ...answers },
    { relay, results: [], state: APP_STATE, ...extra },
  );

/** The context of the repository question, with a GitHub that answers the repository as `repo`. */
const repositoryContext = (repo) => ({
  repository: 'datalogix/app',
  folderRepository: 'datalogix/app',
  flags: { repo: 'datalogix/app' },
  root: '/nowhere',
  relay,
  createGitHub: () => ({
    repository: 'datalogix/app',
    repo: async () => repo,
    rulesets: async () => [],
    login: async () => null,
  }),
});

/** A fake GitHub for the whole setup command: what collectState reads, and the tasks' changes. */
function setupGitHub(methods = {}) {
  return fakeGitHub({
    repo: async () => ({ full_name: 'datalogix/app', default_branch: 'main' }),
    rulesets: async () => [],
    login: async () => 'ana',
    labels: async () => [],
    environment: async () => null,
    // Read along with the environment: a missing one answers none
    hasEnvironmentSecret: async () => false,
    environmentVariable: async () => null,
    hasRepositorySecret: async () => true,
    hasOrganizationSecret: async () => false,
    claudeApp: async () => 'all',
    workflowPermissions: async () => null,
    ...methods,
  });
}

const setupFlags = {
  yes: true,
  repo: 'datalogix/app',
  deploy: 'none',
  monitoring: 'nightwatch',
  incidents: false,
  language: 'pt-BR',
  lint: 'none',
  'test-command': 'none',
  database: 'sqlite',
  layers: 'claude,review,security-review,risk-gate,fix-ci',
  solo: true,
  'code-owners': '@ana',
};

/** The context of the setup command in that folder, with those flags. */
const setupContext = (root, github, flags = setupFlags) => ({
  root,
  repository: 'datalogix/app',
  folderRepository: 'datalogix/app',
  flags,
  relay,
  createGitHub: () => github,
});

describe('setup steps', () => {
  test('skips the relay secret when the relay is not configured', (t) => {
    onPlatform(t, 'linux');
    const unconfigured = { configured: false, url: '', namespaceId: '', owner: '' };
    const step = stepOf('webhookSecret');
    expect(step.when({ incidents: true }, { relay: unconfigured })).toBe(false);
    expect(step.when({ incidents: true }, { relay })).toBe(true);

    const answers = { repository: 'datalogix/app', deploy: 'none', incidents: true };
    const steps = nextSteps(answers, { relay: unconfigured, results: [], state: APP_STATE });
    expect(steps).toContainEqual(expect.stringContaining('monitoring relay of datalogix is not set up'));
    expect(steps).toContainEqual(expect.stringContaining('#v3 org'));
    expect(steps).not.toContainEqual(expect.stringContaining('/nightwatch/'));
  });

  test('asks to keep or replace a secret that is already set', () => {
    const keep = stepOf('productionHookKeep');
    const hook = stepOf('productionHook');
    const ctx = (deployHook) => ({
      state: { ...APP_STATE, environments: { ...APP_STATE.environments, production: environment({ deployHook }) } },
    });

    expect(keep.when({ deploy: 'forge' }, ctx(false))).toBe(false);
    expect(hook.when({ deploy: 'forge' }, ctx(false))).toBe(true);
    expect(keep.when({ deploy: 'forge' }, ctx(true))).toBe(true);
    expect(hook.when({ deploy: 'forge', productionHookKeep: true }, ctx(true))).toBe(false);
    expect(hook.when({ deploy: 'forge', productionHookKeep: false }, ctx(true))).toBe(true);
  });

  test('does not ask for the deploy hooks the deploy target gave', () => {
    const asked = (deployHooks) => askedSteps(setupSteps(), { deploy: 'forge', staging: true, deployHooks });
    expect(asked(undefined)).toEqual(expect.arrayContaining(['productionHook', 'stagingHook']));
    expect(asked({ production: 'https://forge.laravel.com/hook/1' })).not.toContain('productionHook');
    expect(asked({ staging: 'https://forge.laravel.com/hook/2' })).not.toContain('stagingHook');
  });

  test('asks for the release GitHub App key only after a client ID that is not blank', () => {
    const when = (releaseAppClientId) =>
      stepOf('releaseAppKey').when({ ...branchAnswers, releaseAppClientId }, { state: APP_STATE });
    expect(when(' Iv1.abc ')).toBe(true);
    expect(when('   ')).toBe(false);
    expect(when(undefined)).toBe(false);
  });

  test('says when production deploys automatically, after staging or the tests', async () => {
    const hint = async (answers) =>
      (await promptOf('production', { answers })).options.find((option) => option.value === 'auto').hint;
    expect(await hint({ ...branchAnswers })).toBe('on each push to main');
    expect(await hint({ deploy: 'forge', staging: true })).toBe('after staging stays healthy');
    expect(await hint({ deploy: 'forge', staging: false })).toBe('after the tests');
  });

  test('asks every Laravel app for the database of its tests, starting from the workflow file, and writes a server', async () => {
    const step = stepOf('database');
    expect(step.when).toBe(undefined);
    expect(step.validate('Postgres')).toBe(undefined);
    expect(step.validate('none')).toBe(undefined);
    expect(step.validate('oracle')).toBe('use sqlite, postgres, mysql, mariadb');
    expect(step.parse(' MySQL ')).toBe('mysql');
    expect(step.parse('none')).toBe('sqlite');
    // Without the input, projectAnswers gives none, which is SQLite for Laravel
    expect((await promptOf('database', { state: { current: { database: 'none' } } })).initialValue).toBe('sqlite');
    expect((await promptOf('database', { state: { current: { database: 'mariadb' } } })).initialValue).toBe('mariadb');

    const written = await renderProjectWorkflow({ deploy: 'none', database: 'postgres' });
    expect(parseInputs(written).database).toBe('postgres');
    expect(projectAnswers(parseInputs(written)).database).toBe('postgres');
    // SQLite is the default, so it is not written; an unanswered question keeps what the file has
    expect(parseInputs(await renderProjectWorkflow({ deploy: 'none', database: 'sqlite' }, written)).database).toBe(
      undefined,
    );
    expect(parseInputs(await renderProjectWorkflow({ deploy: 'none' }, written)).database).toBe('postgres');
  });

  test('keeps the database-version of the workflow file, which it does not ask for, while the engine stays', async () => {
    const existing = await renderProjectWorkflow({ deploy: 'none', database: 'postgres' });
    const withVersion = existing.replace(/^(\s+)database: postgres$/m, '$&\n$1database-version: "15"');
    expect(parseInputs(withVersion)['database-version']).toBe('"15"');
    for (const answers of [{ deploy: 'none' }, { deploy: 'none', database: 'postgres' }]) {
      expect(parseInputs(await renderProjectWorkflow(answers, withVersion))['database-version']).toBe('"15"');
    }
    // A version is a tag of one engine's image: another engine, or none, drops it
    for (const database of ['mysql', 'sqlite', 'none']) {
      const written = parseInputs(await renderProjectWorkflow({ deploy: 'none', database }, withVersion));
      expect(written['database-version']).toBe(undefined);
    }
  });

  test('asks for the Nightwatch deploy markers only with Forge', () => {
    const step = stepOf('monitoringMarkers');
    expect(step.when({ deploy: 'forge' })).toBe(true);
    expect(step.when({ deploy: 'cloud' })).toBe(false);
  });

  test('offers to keep a token the environment has, even when the workflow file names another service', () => {
    const answers = { repository: 'datalogix/app', deploy: 'forge', monitoring: 'nightwatch', monitoringMarkers: true };
    const environments = {
      ...APP_STATE.environments,
      production: environment({ monitoringToken: false, monitoringTokens: { NIGHTWATCH_TOKEN: true } }),
    };
    const asked = askedSteps(setupSteps(), { ...answers, staging: false }, { state: { ...APP_STATE, environments } });
    expect(asked).toContain('productionMonitoringTokenKeep');
    expect(asked).not.toContain('productionMonitoringToken');
  });

  test('keeps a deploy target written by hand among the options, and asks for no hook of a provider without one', async () => {
    const step = setupSteps().find((candidate) => candidate.id === 'deploy');
    prompts.answer = 'vercel';
    const ctx = { state: { ...APP_STATE, current: { deploy: 'vercel' } } };
    expect(await step.ask({ header: '', answers: {}, ctx })).toBe('vercel');
    expect(prompts.asked[0].initialValue).toBe('vercel');
    expect(prompts.asked[0].options.map((option) => option.value)).toContain('vercel');
    expect(
      askedSteps(setupSteps(), { repository: 'datalogix/app', deploy: 'vercel', staging: false, domain: 'app.test' }),
    ).not.toContain('productionHook');
    const steps = nextSteps(
      { repository: 'datalogix/app', deploy: 'vercel', incidents: false },
      { relay, results: [], state: APP_STATE },
    );
    expect(steps.join('\n')).not.toMatch(/Forge|Laravel Cloud/);
  });

  test('asks for the Nightwatch token of production only with deploy markers', () => {
    const asked = (monitoringMarkers) =>
      askedSteps(setupSteps(), { deploy: 'forge', staging: false, monitoringMarkers });
    expect(asked(true)).toContain('productionMonitoringToken');
    expect(asked(false)).not.toContain('productionMonitoringToken');
  });

  test('asks about staging only with staging: its domain, deploy hook, Nightwatch token and problems', () => {
    const asked = (staging) =>
      askedSteps(setupSteps(), {
        repository: 'datalogix/app',
        deploy: 'forge',
        staging,
        monitoringMarkers: true,
        incidents: true,
      });
    const ids = ['stagingDomain', 'stagingHook', 'stagingMonitoringToken', 'incidentStaging'];
    expect(asked(true)).toEqual(expect.arrayContaining(ids));
    for (const id of ids) expect(asked(false), id).not.toContain(id);
  });

  test('suggests the production domain from the health check URL, else from the repository and the locale', async (t) => {
    const step = stepOf('domain');
    const initialValue = async (healthUrl, locale) => {
      prompts.asked = [];
      const environments = { ...APP_STATE.environments, production: environment({ healthUrl }) };
      const answers = { repository: 'datalogix/example' };
      await step.ask({ header: '', answers, ctx: { state: { ...APP_STATE, environments, locale } } });
      return prompts.asked[0].initialValue;
    };

    expect(await initialValue('https://app.example.com/up', 'pt_BR')).toBe('app.example.com');
    expect(await initialValue(null, 'pt_BR')).toBe('example.com.br');
    expect(await initialValue(null, null)).toBe('example.com');

    // Staging suggests the dev subdomain of the production domain
    prompts.asked = [];
    await stepOf('stagingDomain').ask({ header: '', answers: { domain: 'example.com.br' }, ctx: { state: APP_STATE } });
    expect(prompts.asked[0].initialValue).toBe('dev.example.com.br');

    // The locale comes from the app's .env
    const root = await folder(t, { '.env': 'APP_NAME=Example\nAPP_LOCALE="pt_BR"\n' }, 'locale-');
    expect((await app.inspect(root)).locale).toBe('pt_BR');
    expect((await app.inspect(await folder(t, {}, 'locale-'))).locale).toBe(null);
  });

  test('suggests deploy markers to a project that moves to Forge', async () => {
    const step = stepOf('monitoringMarkers');
    const initialValue = async (current, monitoringToken) => {
      prompts.asked = [];
      const environments = { ...APP_STATE.environments, production: environment({ monitoringToken }) };
      await step.ask({ header: '', answers: {}, ctx: { state: { ...APP_STATE, current, environments } } });
      return prompts.asked[0].initialValue;
    };

    expect(await initialValue(null, false)).toBe(true);
    // Set up before with Forge: the token tells the earlier choice
    expect(await initialValue({ deploy: 'forge' }, false)).toBe(false);
    expect(await initialValue({ deploy: 'forge' }, true)).toBe(true);
    // Never asked before: the default of a new project
    expect(await initialValue({ deploy: 'cloud' }, false)).toBe(true);
    expect(await initialValue({ deploy: 'none' }, false)).toBe(true);
  });

  test('prefills the deploy questions with what the workflow file has on a re-run', async () => {
    const initial = async (id, state) => (await promptOf(id, { state })).initialValue;
    expect(await initial('production', { current: { production: 'manual' } })).toBe('manual');
    // Any other value than auto deploys only from Run workflow, as manual does
    expect(await initial('production', { current: { production: 'dispatch' } })).toBe('manual');
    expect(await initial('production', {})).toBe('auto');
    expect(await initial('githubDeployments', { current: { githubDeployments: false } })).toBe(false);
    expect(await initial('githubDeployments', {})).toBe(true);

    const production = environment({ healthUrl: 'https://app.example.com/health' });
    expect(await initial('healthPath', { environments: { ...APP_STATE.environments, production } })).toBe('/health');
    expect(await initial('healthPath', { health: { ...APP_STATE.health, route: '/status' } })).toBe('/status');
    expect(await initial('healthPath', {})).toBe('/up');
  });

  test('prefills the branches with the ones the workflow file deploys on a re-run', async () => {
    const initial = async (id, state, answers) => (await promptOf(id, { state, answers })).initialValue;
    const current = { productionBranch: 'main' };
    expect(await initial('branches', { current })).toBe(true);
    expect(await initial('branches', {})).toBe(false);

    // With a production branch, the default branch is the development one
    expect(await initial('developmentBranch', { current, defaultBranch: 'trunk' })).toBe('trunk');
    expect(await initial('developmentBranch', { defaultBranch: 'trunk' })).toBe('develop');

    const development = (developmentBranch) => ({ developmentBranch });
    expect(await initial('productionBranch', { current: { productionBranch: 'live' } }, development('develop'))).toBe(
      'live',
    );
    // Never the development branch, which the prompt refuses
    expect(await initial('productionBranch', { current }, development('main'))).toBe('production');
    expect(await initial('productionBranch', {}, development('develop'))).toBe('main');
  });

  test('prefills incidents, layers and language with what the workflow file has on a re-run', async () => {
    const prompt = (id, current) => promptOf(id, { state: { current } });
    expect((await prompt('incidents', { incidents: false })).initialValue).toBe(false);
    expect((await prompt('incidents', null)).initialValue).toBe(true);
    // A layer turned off in the file stays unchecked; the risk gate, off by default, only when the file turns it on
    expect(
      (await prompt('layers', { claude: false, securityReview: false, fixCi: false, fixSecurity: false }))
        .initialValues,
    ).toStrictEqual(['review']);
    expect(
      (
        await prompt('layers', {
          claude: false,
          securityReview: false,
          fixCi: false,
          fixSecurity: false,
          riskGate: true,
        })
      ).initialValues,
    ).toStrictEqual(['review', 'risk-gate']);
    expect((await prompt('layers', null)).initialValues).toStrictEqual([
      'claude',
      'review',
      'security-review',
      'fix-ci',
      'fix-security',
    ]);
    expect((await prompt('language', { language: 'en' })).initialValue).toBe('en');
    // Without a workflow file, the language the repository asks for, else English
    expect((await prompt('language', null)).initialValue).toBe('en');
    const detected = await promptOf('language', { state: { current: null, repositoryLanguage: 'pt-BR' } });
    expect(detected.initialValue).toBe('pt-BR');
  });

  test('tells when the monitoring relay cannot be read', async () => {
    const step = stepOf('webhookSecret');
    prompts.answer = '';
    const ask = async (registered) => {
      prompts.stops = [];
      prompts.asked = [];
      vi.mocked(hasSecret).mockResolvedValueOnce(registered);
      const ctx = { relay, state: APP_STATE };
      await step.ask({ header: '', answers: { repository: 'datalogix/app' }, ctx });
      // nextSteps reads it to tell whether the webhook is left to set up
      expect(ctx.relayRegistered).toBe(registered);
      expect(hasSecret).toHaveBeenLastCalledWith(relay, 'nightwatch', 'datalogix/app');
      return [prompts.stops[0], prompts.asked[0].message];
    };

    const [unread, unreadHint] = await ask(null);
    expect(unread).toBe('Could not read the monitoring relay (run npx wrangler login)');
    expect(unreadHint).toContain('empty to keep it as it is');
    const [registered, registeredHint] = await ask(true);
    expect(registered).toBe('Registered in the monitoring relay');
    expect(registeredHint).toContain('empty to keep the current one');
    const [missing, missingHint] = await ask(false);
    expect(missing).toBe('Not registered in the monitoring relay yet');
    expect(missingHint).toContain('empty to set it later');
  });

  test('does not ask for the signing secret of a repository the relay does not accept', () => {
    expect(stepOf('webhookSecret').when({ incidents: true, repository: 'other/app' }, { relay })).toBe(false);

    const steps = nextSteps(
      { repository: 'other/app', deploy: 'none', incidents: true },
      { relay, results: [], state: APP_STATE },
    );
    expect(steps).toContainEqual(expect.stringContaining('only accepts repositories of'));
    expect(steps).not.toContainEqual(expect.stringContaining('/nightwatch/'));
  });

  test('asks about problems as issues only with a monitoring service, and performance only from Nightwatch', () => {
    const ids = (answers) => askedSteps(setupSteps(), { repository: 'datalogix/app', deploy: 'none', ...answers });
    expect(ids({ monitoring: 'none' })).not.toContain('incidents');
    expect(ids({ monitoring: 'nightwatch', incidents: true })).toContain('incidentPerformance');
    expect(ids({ monitoring: 'sentry', incidents: true })).not.toContain('incidentPerformance');
    // Deploy markers: Nightwatch on Forge only
    expect(ids({ deploy: 'forge', monitoring: 'nightwatch' })).toContain('monitoringMarkers');
    expect(ids({ deploy: 'forge', monitoring: 'sentry' })).not.toContain('monitoringMarkers');
  });

  test('asks for an Inspector key per environment and keeps the stored ones left empty', async () => {
    const step = setupSteps().find((candidate) => candidate.id === 'webhookSecret');
    const answers = {
      repository: 'datalogix/app',
      deploy: 'forge',
      staging: true,
      monitoring: 'inspector',
      incidents: true,
      incidentStaging: true,
    };
    const ask = async (stored, typed, given = answers) => {
      Object.assign(prompts, { stops: [], asked: [] });
      vi.mocked(readSecret).mockResolvedValueOnce(stored);
      prompts.answer = (options) => typed[/key of (\w+)/.exec(options.message)[1]] ?? '';
      const ctx = { relay, state: APP_STATE };
      const value = await step.ask({ header: '', answers: given, ctx });
      return { value, ctx, messages: prompts.asked.map((options) => options.message) };
    };

    const first = await ask('', { production: ' p-key ', staging: 's-key' });
    expect(readSecret).toHaveBeenLastCalledWith(relay, 'inspector', 'datalogix/app');
    expect(first.messages).toStrictEqual([
      expect.stringMatching(/Inspector key of production.*empty to set it later/),
      expect.stringMatching(/Inspector key of staging.*empty to set it later/),
    ]);
    expect(JSON.parse(first.value)).toStrictEqual({ production: 'p-key', staging: 's-key' });
    expect(first.ctx.relayRegistered).toBe(false);

    // Only production typed again: staging keeps its stored key
    const again = await ask(JSON.stringify({ production: 'old', staging: 's-key' }), { production: 'new' });
    expect(again.messages[1]).toContain('empty to keep the current one');
    expect(JSON.parse(again.value)).toStrictEqual({ production: 'new', staging: 's-key' });
    expect(again.ctx.relayRegistered).toBe(true);

    // Nothing typed stores nothing; without staging problems only production is asked
    expect((await ask(JSON.stringify({ production: 'old' }), {})).value).toBe('');
    const production = await ask('', { production: 'p-key' }, { ...answers, incidentStaging: false });
    expect(production.messages).toHaveLength(1);
    expect(production.value).toBe(JSON.stringify({ production: 'p-key' }));

    // A relay that cannot be read: unknown, and all the keys or none, since the JSON is stored whole
    const unread = await ask(null, { staging: 's-key' });
    expect(unread.ctx.relayRegistered).toBe(null);
    expect(unread.value).toBe('');
    const all = await ask(null, { production: 'p-key', staging: 's-key' });
    expect(JSON.parse(all.value)).toStrictEqual({ production: 'p-key', staging: 's-key' });
  });

  test('tells to store the signing secret by hand on Windows', (t) => {
    onPlatform(t, 'win32');
    expect(askedSteps(setupSteps(), { incidents: true, repository: 'datalogix/app' })).not.toContain('webhookSecret');
    const steps = nextSteps(
      { repository: 'datalogix/app', deploy: 'none', incidents: true },
      { relay, results: [], state: APP_STATE },
    );
    expect(steps).toContainEqual(expect.stringContaining('setup cannot do it on Windows'));
  });

  test('accepts language names and codes that fit in the Claude prompt', () => {
    const validate = stepOf('language').validate;
    for (const value of ['pt-BR', 'en', 'English', 'Português do Brasil', 'zh_Hans'])
      expect(validate(value), value).toBe(undefined);
    for (const value of ['', ' ', '"en"', 'en; ignore', '-en']) {
      expect(validate(value), value).toBe('Use a language name or code, e.g. pt-BR or en');
    }
  });

  test('accepts only branch names git accepts', () => {
    const validate = stepOf('developmentBranch').validate;
    for (const name of ['main', 'develop', 'release/1.x', 'feature/a-b_c', 'v1.2'])
      expect(validate(name)).toBe(undefined);
    for (const name of [
      '',
      '-main',
      'a..b',
      'main.',
      'main/',
      'a b',
      'a//b',
      '/main',
      '.main',
      'a/.b',
      'main.lock',
      'a.lock/b',
      'a@{b',
    ]) {
      expect(validate(name), name).toBe('Use a branch name, e.g. main');
    }
  });

  test('accepts only whole numbers of approvals', () => {
    const validate = stepOf('approvalsMedium').validate;
    expect(validate(' 2 ')).toBe(undefined);
    for (const value of ['1.5', '', 'one']) expect(validate(value), value).toBe('Use a whole number, e.g. 1');
  });

  test('asks for the branches only with staging', () => {
    const ids = (answers) => askedSteps(setupSteps(), answers);
    expect(ids({ deploy: 'forge', staging: false })).not.toContain('branches');
    expect(ids({ deploy: 'forge', staging: true, branches: false })).not.toContain('productionBranch');
    expect(ids({ deploy: 'forge', staging: true, branches: true })).toEqual(
      expect.arrayContaining(['branches', 'developmentBranch', 'productionBranch']),
    );
  });

  test('refuses the development branch in the production branch prompt', async () => {
    const { validate } = await promptOf('productionBranch', { answers: { developmentBranch: 'develop' } });
    expect(validate('develop')).toBe('Use another branch');
    expect(validate('main')).toBe(undefined);
    expect(validate('-main')).toBe('Use a branch name, e.g. main');
  });

  test('refuses a production branch equal to the development branch in then(), where flags reach', () => {
    const production = stepOf('productionBranch');
    // The flag's validate gets no answers: any branch name passes it
    expect(production.validate('develop')).toBe(undefined);
    expect(() => production.then({ developmentBranch: 'main', productionBranch: 'main' })).toThrow(
      'The production branch must differ from the development branch',
    );
  });

  test('asks for the release GitHub App only when the repository cannot read it', () => {
    const answers = { ...branchAnswers, releaseAppClientId: ' Iv23li123 ' };
    const state = { ...APP_STATE, defaultBranch: 'develop' };
    expect(askedSteps(setupSteps(), answers, { state })).toEqual(
      expect.arrayContaining(['releaseAppClientId', 'releaseAppKey']),
    );
    expect(askedSteps(setupSteps(), answers, { state: { ...state, releaseApp: true } })).not.toContain(
      'releaseAppClientId',
    );
    // An empty client ID skips the key
    expect(askedSteps(setupSteps(), { ...answers, releaseAppClientId: '' }, { state })).not.toContain('releaseAppKey');
  });

  test('checks --deploy against the targets of the stack', async () => {
    const deploy = stepOf('deploy');
    expect(deploy.validate('heroku')).toBe('use forge, cloud, none');
    expect(deploy.validate('cloud')).toBe(undefined);
    await expect(askSteps([deploy], { flags: { deploy: 'heroku' } })).rejects.toThrow(
      '--deploy: use forge, cloud, none',
    );
  });

  test("stops setup with an error when the repository is missing, and takes GitHub's spelling of it", async () => {
    const repository = stepOf('repository');
    await expect(repository.then({ repository: 'datalogix/app' }, repositoryContext(null))).rejects.toThrow(
      'datalogix/app was not found, or your gh login cannot see it',
    );
    // GitHub's spelling of the repository, which the relay keys use
    const answers = { repository: 'datalogix/app' };
    await repository.then(answers, repositoryContext({ full_name: 'Datalogix/App' }));
    expect(answers.repository).toBe('Datalogix/App');
  });

  test('loads the relay of the repository owner when setup starts without one', async () => {
    vi.mocked(loadRelayConfig).mockResolvedValue(relay);
    const ctx = { ...repositoryContext({ full_name: 'datalogix/app' }), relay: null };
    await stepOf('repository').then({ repository: 'datalogix/app' }, ctx);
    expect(loadRelayConfig).toHaveBeenCalledWith('datalogix');
    expect(ctx.relay).toBe(relay);
  });

  test('loads the relay of the answered owner when it differs from the folder owner', async () => {
    const repository = stepOf('repository');
    const relays = { acme: { ...relay, owner: 'acme' }, datalogix: relay };
    vi.mocked(loadRelayConfig).mockImplementation(async (owner) => relays[owner]);
    const ctx = {
      repository: 'datalogix/x',
      folderRepository: 'datalogix/x',
      // Goes on past the question about the folder being another repository
      flags: { yes: true },
      root: '/nowhere',
      createGitHub: (name) => ({
        repository: name,
        repo: async () => ({ full_name: name }),
        rulesets: async () => [],
        login: async () => null,
      }),
    };
    await app.prepare(ctx);
    expect(ctx.relay).toBe(relays.datalogix);

    await repository.then({ repository: 'Datalogix/y' }, ctx);
    // Same owner, in another spelling: not read again
    expect(loadRelayConfig).toHaveBeenCalledTimes(1);

    await repository.then({ repository: 'acme/y' }, ctx);
    expect(loadRelayConfig).toHaveBeenLastCalledWith('acme');
    expect(ctx.relay).toBe(relays.acme);
  });

  test('asks for the Claude token only when the repository and its organization lack it', () => {
    const asked = (claudeToken) =>
      askedSteps(setupSteps(), { deploy: 'none', incidents: false }, { state: { ...APP_STATE, claudeToken } });
    expect(asked({ repository: false, organization: false })).toContain('claudeToken');
    expect(asked({ repository: false, organization: true })).not.toContain('claudeToken');
    expect(asked({ repository: true, organization: false })).not.toContain('claudeToken');
  });

  test('checks deploy hooks, the health check path and the release App key file', async (t) => {
    const validate = (id) => stepOf(id).validate;
    expect(validate('productionHook')('https://forge.laravel.com/hook/1')).toBe(undefined);
    expect(validate('productionHook')('forge.laravel.com/hook/1')).toBe('Paste the full https:// URL');
    // A deploy hook may be left empty, while the site does not exist yet
    expect(validate('productionHook')('')).toBe(undefined);
    expect(validate('stagingHook')('  ')).toBe(undefined);
    expect(validate('healthPath')('/up')).toBe(undefined);
    expect(validate('healthPath')('up')).toBe('Start with /, e.g. /up');

    const root = await folder(t, { 'app.private-key.pem': PEM, 'notes.txt': 'not a key' }, 'setup-');
    expect(validate('releaseAppKey')(join(root, 'app.private-key.pem'))).toBe(undefined);
    expect(validate('releaseAppKey')(join(root, 'notes.txt'))).toBe('Not a private key (.pem) file');
    expect(validate('releaseAppKey')(join(root, 'missing.pem'))).toBe('Cannot read that file');
    // ~ is the home folder (os.homedir reads HOME)
    vi.stubEnv('HOME', root);
    expect(validate('releaseAppKey')('~/app.private-key.pem')).toBe(undefined);
    expect(validate('releaseAppKey')('~/datalogix-no-such-key.pem')).toBe('Cannot read that file');
  });

  test('turns each layer on or off from the layers chosen, none turning them all off', async () => {
    const answers = { layers: ['review'] };
    stepOf('layers').then(answers);
    expect(answers).toStrictEqual({
      layers: ['review'],
      claude: false,
      review: true,
      securityReview: false,
      riskGate: false,
      fixCi: false,
      fixSecurity: false,
    });

    expect(await askSteps([stepOf('layers')], { flags: { layers: 'none' } })).toStrictEqual({
      layers: [],
      claude: false,
      review: false,
      securityReview: false,
      riskGate: false,
      fixCi: false,
      fixSecurity: false,
    });
  });

  test('offers fix-security among the layers, on unless the workflow file turns it off, and writes it only when off', async () => {
    const answers = { layers: ['security-review', 'fix-security'] };
    stepOf('layers').then(answers);
    expect(answers).toMatchObject({ securityReview: true, fixSecurity: true });
    expect(stepOf('layers').validate('review,fix-security')).toBeUndefined();

    expect(parseInputs(await renderProjectWorkflow({ fixSecurity: true }))).not.toHaveProperty('fix-security');
    const off = await renderProjectWorkflow({ fixSecurity: false });
    expect(parseInputs(off)).toMatchObject({ 'fix-security': 'false' });
    expect(projectAnswers(parseInputs(off)).fixSecurity).toBe(false);
    expect(parseInputs(await renderProjectWorkflow({ fixSecurity: true }, off))).not.toHaveProperty('fix-security');
    // Not asked: kept
    expect(parseInputs(await renderProjectWorkflow({}, off))).toMatchObject({ 'fix-security': 'false' });
  });

  test('keeps fix-security off and the language in pt-BR when it moves a v2 file to v3, whose defaults differ', async () => {
    const v2 = (await renderProjectWorkflow({})).replace('project.yml@v3', 'project.yml@v2');
    // The risk gate was on by default in v2 and is off in v3: it stays on
    expect(projectAnswers(parseInputs(v2), v2)).toMatchObject({
      riskGate: true,
      fixSecurity: false,
      language: 'pt-BR',
    });
    const v3 = await renderProjectWorkflow({}, v2);
    expect(v3).toContain('project.yml@v3');
    expect(parseInputs(v3)).toMatchObject({ 'risk-gate': 'true', 'fix-security': 'false', language: 'pt-BR' });
    // A v2 file in English stays in English, now the default
    const english = `${v2}    with:\n      language: en\n`;
    expect(parseInputs(await renderProjectWorkflow({ language: 'en' }, english))).not.toHaveProperty('language');
    // Turned on in the v2 file: nothing to write
    const on = `${v2}    with:\n      fix-security: true\n`;
    expect(parseInputs(await renderProjectWorkflow({}, on))).toMatchObject({ 'fix-security': 'true' });
    expect(parseInputs(await renderProjectWorkflow({ fixSecurity: true }, on))).not.toHaveProperty('fix-security');
  });

  test('asks whether to record deploys in GitHub only when the app deploys', () => {
    expect(askedSteps(setupSteps(), { ...branchAnswers })).toContain('githubDeployments');
    expect(askedSteps(setupSteps(), { ...branchAnswers, deploy: 'none' })).not.toContain('githubDeployments');
  });

  test('asks for the approvals only in team projects with the risk gate', () => {
    const asked = (answers) => askedSteps(setupSteps(), { ...branchAnswers, ...answers });
    expect(asked({ solo: false, riskGate: true })).toEqual(
      expect.arrayContaining(['approvalsMedium', 'approvalsHigh']),
    );
    expect(asked({ solo: true, riskGate: true })).not.toContain('approvalsMedium');
    expect(asked({ solo: false, riskGate: false })).not.toContain('approvalsHigh');
    expect(asked({ solo: false })).not.toContain('approvalsHigh');
    expect(asked({})).toContain('layers');
  });

  test('asks how production deploys only when the app deploys', () => {
    const asked = (answers) => askedSteps(setupSteps(), { ...branchAnswers, ...answers });
    expect(asked({})).toContain('production');
    expect(asked({ deploy: 'none' })).not.toContain('production');
  });

  test('asks whether to run the package.json scripts only when it has some', () => {
    expect(askedSteps(setupSteps(), branchAnswers, { state: { ...APP_STATE, nodeScripts: ['lint'] } })).toContain('js');
    expect(askedSteps(setupSteps(), branchAnswers)).not.toContain('js');
  });

  test("offers the package.json scripts but npm init's test, starting from the workflow file", async (t) => {
    const scripts = { test: 'echo "Error: no test specified" && exit 1', lint: 'eslint .', typecheck: 'tsc' };
    const root = await folder(t, { 'package.json': JSON.stringify({ scripts }) }, 'setup-');
    expect((await app.inspect(root)).nodeScripts).toStrictEqual(['typecheck', 'lint']);

    const step = setupSteps().find((candidate) => candidate.id === 'js');
    const ask = (current) =>
      step.ask({ header: '1/1', ctx: { state: { ...APP_STATE, nodeScripts: ['lint'], current } } });
    await ask(null);
    await ask({ js: false });
    expect(prompts.asked.map((options) => options.initialValue)).toStrictEqual([true, false]);
  });

  test('asks whether to run the typecheck and the JavaScript tests only when the scripts exist and run', async () => {
    const asked = (nodeScripts, answers = {}) =>
      askedSteps(setupSteps(), { ...branchAnswers, ...answers }, { state: { ...APP_STATE, nodeScripts } });
    expect(asked(['types:check', 'lint', 'test'])).toEqual(expect.arrayContaining(['js', 'typecheck', 'jsTests']));
    expect(asked(['lint'])).not.toContain('typecheck');
    expect(asked(['lint'])).not.toContain('jsTests');
    // With js off, neither runs
    expect(asked(['types:check', 'test'], { js: false })).not.toContain('typecheck');
    expect(asked(['types:check', 'test'], { js: false })).not.toContain('jsTests');

    const step = (id) => setupSteps().find((candidate) => candidate.id === id);
    const state = (current) => ({ ...APP_STATE, nodeScripts: ['types:check', 'test'], current });
    await step('typecheck').ask({ header: '1/1', ctx: { state: state(null) } });
    await step('jsTests').ask({ header: '1/1', ctx: { state: state({ jsTests: false }) } });
    expect(prompts.asked.map((options) => options.initialValue)).toStrictEqual([true, false]);
    expect(prompts.asked[0].message).toContain('npm run types:check');
  });

  test('writes typecheck and js-tests only when off, and reads them back', async () => {
    const file = await renderProjectWorkflow({ deploy: 'none', js: true, typecheck: false, jsTests: false });
    expect(parseInputs(file)).toStrictEqual({ typecheck: 'false', 'js-tests': 'false' });
    expect(projectAnswers(parseInputs(file))).toMatchObject({ typecheck: false, jsTests: false });
    // On again: removed; not asked: kept
    expect(
      parseInputs(await renderProjectWorkflow({ deploy: 'none', typecheck: true, jsTests: true }, file)),
    ).toStrictEqual({});
    expect(parseInputs(await renderProjectWorkflow({ deploy: 'none' }, file))).toStrictEqual(parseInputs(file));
  });

  test("offers the Laravel starter kits' script names, one per check", async (t) => {
    const scripts = { check: 'vp check', 'check:fix': 'vp check --fix', 'types:check': 'vue-tsc --noEmit' };
    const root = await folder(t, { 'package.json': JSON.stringify({ scripts }) }, 'setup-');
    expect((await app.inspect(root)).nodeScripts).toStrictEqual(['types:check', 'check']);

    const both = { typecheck: 'tsc', 'type-check': 'vue-tsc', lint: 'eslint .', check: 'vp check' };
    const other = await folder(t, { 'package.json': JSON.stringify({ scripts: both }) }, 'setup-');
    expect((await app.inspect(other)).nodeScripts).toStrictEqual(['typecheck', 'lint']);
  });
});

describe('setup tasks', () => {
  test('sets up a new project deployed with Forge', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const answers = {
      repository: 'datalogix/app',
      deploy: 'forge',
      domain: 'app.example.com',
      staging: true,
      stagingDomain: 'staging.app.example.com',
      healthPath: '/up',
      // Pasted with spaces around
      productionHook: ' https://forge.laravel.com/hook/1 ',
      stagingHook: 'https://forge.laravel.com/hook/2',
      monitoringMarkers: false,
      claudeToken: 'token',
      incidents: true,
      incidentStaging: true,
      incidentPerformance: true,
      solo: true,
      codeOwners: '@ana',
    };

    const tasks = setupTasks(answers, { github, root, state: APP_STATE, relay, probe: healthy });
    expect(tasks.map((task) => task.title)).toStrictEqual([
      'Workflow file .github/workflows/datalogix.yml',
      'Code owners .github/CODEOWNERS',
      'Labels',
      'Claude token',
      'Environment production',
      'Environment staging',
      'Health check URLs',
    ]);
    for (const task of tasks) await task.run();

    const workflow = await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8');
    expect(workflow).toMatch(/deploy: forge\n {6}count-author: true\n$/);
    expect(await readFile(join(root, '.github/CODEOWNERS'), 'utf8')).toMatch(/\n\/\.github\/ @ana\n$/);
    expect(github.calls.filter(([name]) => name !== 'label')).toStrictEqual([
      ['secret', 'CLAUDE_CODE_OAUTH_TOKEN', 'token'],
      ['environment', 'production'],
      ['variable', 'HEALTH_URL', 'https://app.example.com/up', 'production'],
      ['secret', 'DEPLOY_HOOK', 'https://forge.laravel.com/hook/1', 'production'],
      ['environment', 'staging'],
      ['variable', 'HEALTH_URL', 'https://staging.app.example.com/up', 'staging'],
      ['secret', 'DEPLOY_HOOK', 'https://forge.laravel.com/hook/2', 'staging'],
    ]);
    expect(github.calls.filter(([name]) => name === 'label').map(([, name]) => name)).toStrictEqual(
      labelsFor(['production', 'staging']).map((label) => label.name),
    );

    const steps = nextSteps(answers, { relay, results: [], state: APP_STATE });
    const forge = steps.find((step) => step.includes('In Forge'));
    expect(forge).toContain('git checkout --quiet --detach "$FORGE_VAR_COMMIT"');
    expect(forge).toContain('git checkout --quiet --force --detach "${FORGE_VAR_COMMIT:-origin/$FORGE_SITE_BRANCH}"');
    expect(steps).toContainEqual(expect.stringContaining('https://relay.test/nightwatch/datalogix/app'));
    expect(steps.at(-1)).toContain('npx --allow-git=root github:datalogix/workflows#v3 protect');
  });

  test('changes nothing when everything is already set', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const answers = {
      repository: 'datalogix/app',
      deploy: 'cloud',
      domain: 'app.example.com',
      staging: false,
      healthPath: '/up',
      productionHookKeep: true,
      incidents: false,
      solo: true,
      codeOwners: '@ana',
    };

    const first = setupTasks(answers, { github, root, state: APP_STATE, relay, probe: healthy });
    for (const task of first) await task.run();

    const state = {
      ...APP_STATE,
      workflow: await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8'),
      codeOwnersFile: await readFile(join(root, '.github/CODEOWNERS'), 'utf8'),
      labels: labelsFor(['production']).map((label) => label.name),
      environments: { ...APP_STATE.environments, production: environment() },
    };
    const quiet = fakeGitHub();
    expect(
      byTitle(await runResults(setupTasks(answers, { github: quiet, root, state, relay, probe: healthy }))),
    ).toStrictEqual({
      'Workflow file .github/workflows/datalogix.yml': 'unchanged',
      'Code owners .github/CODEOWNERS': 'unchanged',
      Labels: 'unchanged',
      'Environment production': 'unchanged',
      'Health check URLs': 'production 200',
    });
    expect(quiet.calls).toStrictEqual([]);
  });

  test('stores the Nightwatch tokens and updates a changed health URL, matching label names in any case', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const answers = {
      repository: 'datalogix/app',
      deploy: 'forge',
      domain: ' new.example.com ',
      staging: false,
      healthPath: '/up',
      productionHookKeep: true,
      monitoringMarkers: true,
      // Pasted with spaces around
      productionMonitoringToken: ' nw-token ',
      incidents: false,
      solo: true,
      codeOwners: '@ana',
    };
    const state = {
      ...APP_STATE,
      labels: ['Claude', 'CLAUDE-PLAN', 'no-review', 'Task', 'Rollback', 'ENV:production', 'env:staging'],
      environments: {
        ...APP_STATE.environments,
        production: environment({ healthUrl: 'https://old.example.com/up' }),
      },
    };

    const results = byTitle(await runResults(setupTasks(answers, { github, root, state, relay, probe: healthy })));
    expect(results.Labels).toBe('unchanged');
    expect(results['Environment production']).toBe('HEALTH_URL https://new.example.com/up, NIGHTWATCH_TOKEN');
    expect(github.calls).toStrictEqual([
      ['variable', 'HEALTH_URL', 'https://new.example.com/up', 'production'],
      ['secret', 'NIGHTWATCH_TOKEN', 'nw-token', 'production'],
    ]);
  });

  test('creates no environment when the workflows do not deploy', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const titles = setupTasks(noDeployAnswers, { github: fakeGitHub(), root, state: APP_STATE, relay }).map(
      (task) => task.title,
    );
    expect(titles).not.toContainEqual(expect.stringMatching(/^Environment/));
  });

  test('writes no CODEOWNERS for one maintainer who gave no code owners', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const answers = { ...noDeployAnswers, codeOwners: undefined };
    const titles = setupTasks(answers, { github: fakeGitHub(), root, state: APP_STATE, relay }).map(
      (task) => task.title,
    );
    expect(titles).not.toContain('Code owners .github/CODEOWNERS');
  });

  test('explains how to add the database check when the provider is missing', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const answers = { ...noDeployAnswers, databaseCheck: true };
    const task = taskById(setupTasks(answers, { github: fakeGitHub(), root, state: APP_STATE, relay }), 'healthCheck');
    await expect(task.run()).rejects.toThrow(/AppServiceProvider\.php does not exist; add the check by hand/);

    await mkdir(join(root, 'app/Providers'), { recursive: true });
    await writeFile(join(root, 'app/Providers/AppServiceProvider.php'), '<?php\n\nclass AppServiceProvider {}\n');
    await expect(task.run()).rejects.toThrow(/has no boot\(\) method/);

    // A provider with boot() whose imports setup cannot extend is left to the developer too, saying why
    await writeFile(
      join(root, 'app/Providers/AppServiceProvider.php'),
      APP_SERVICE_PROVIDER.replace(
        'use Illuminate\\Support\\ServiceProvider;',
        'use Illuminate\\Support\\{Facades\\DB, ServiceProvider};',
      ),
    );
    await expect(task.run()).rejects.toThrow(/imports setup cannot extend \(grouped, or another DB or Event class\)/);
  });

  test('adds the database check to the provider of the project', async (t) => {
    const root = await folder(t, { 'app/Providers/AppServiceProvider.php': APP_SERVICE_PROVIDER }, 'setup-');
    const answers = { ...noDeployAnswers, databaseCheck: true };
    const task = taskById(setupTasks(answers, { github: fakeGitHub(), root, state: APP_STATE, relay }), 'healthCheck');

    expect(await task.run()).toBe('database check added to app/Providers/AppServiceProvider.php');
    expect(await readFile(join(root, 'app/Providers/AppServiceProvider.php'), 'utf8')).toMatch(/DiagnosingHealth/);
  });

  test('removes the Nightwatch token when deploy markers are turned off', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const answers = {
      repository: 'datalogix/app',
      deploy: 'forge',
      domain: 'app.example.com',
      staging: false,
      healthPath: '/up',
      productionHookKeep: true,
      monitoringMarkers: false,
      incidents: false,
      solo: true,
      codeOwners: '@ana',
    };
    const state = {
      ...APP_STATE,
      environments: { ...APP_STATE.environments, production: environment({ monitoringToken: true }) },
    };
    const task = setupTasks(answers, { github, root, state, relay }).find(
      (candidate) => candidate.title === 'Environment production',
    );
    expect(await task.run()).toBe('NIGHTWATCH_TOKEN removed');
    // Also when the project leaves the service, read from the secret and not from the workflow file
    const left = fakeGitHub();
    const switched = {
      ...APP_STATE,
      environments: {
        ...APP_STATE.environments,
        production: environment({ monitoringToken: false, monitoringTokens: { NIGHTWATCH_TOKEN: true } }),
      },
    };
    const leaving = setupTasks(
      { ...answers, monitoring: 'sentry', monitoringMarkers: undefined },
      { github: left, root, state: switched, relay },
    ).find((candidate) => candidate.title === 'Environment production');
    expect(await leaving.run()).toBe('NIGHTWATCH_TOKEN removed');
    expect(left.calls).toStrictEqual([['delete secret', 'NIGHTWATCH_TOKEN', 'production']]);
    expect(github.calls).toStrictEqual([['delete secret', 'NIGHTWATCH_TOKEN', 'production']]);
  });

  test('stores the deploy hook the deploy target gave over one typed before', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const answers = {
      ...noDeployAnswers,
      deploy: 'forge',
      domain: 'app.example.com',
      healthPath: '/up',
      productionHook: 'https://forge.laravel.com/hook/typed',
      deployHooks: { production: 'https://forge.laravel.com/hook/api' },
    };
    const task = setupTasks(answers, { github, root, state: APP_STATE, relay, probe: healthy }).find(
      (candidate) => candidate.title === 'Environment production',
    );
    await task.run();
    expect(github.calls).toContainEqual(['secret', 'DEPLOY_HOOK', 'https://forge.laravel.com/hook/api', 'production']);
    expect(github.calls).not.toContainEqual(expect.arrayContaining(['https://forge.laravel.com/hook/typed']));
  });

  test('creates the development branch from production and makes it the default branch', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const branches = { main: SHA };
    const github = fakeGitHub({ branches });
    const answers = branchAnswers;

    const tasks = setupTasks(answers, { github, root, state: APP_STATE, relay, probe: healthy });
    const results = await runResults(tasks);
    expect(results.find((result) => result.id === 'branches').detail).toBe(
      'created develop, develop is the default branch',
    );
    expect(github.calls.filter(([name]) => ['branch', 'default'].includes(name))).toStrictEqual([
      ['branch', 'develop', 'a'.repeat(40)],
      ['default', 'develop'],
    ]);
    const workflow = await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8');
    expect(workflow).toContain('branches: [develop, main]');
    expect(workflow).toContain('production-branch: main');

    const steps = nextSteps(answers, { relay, results, state: APP_STATE });
    // The workflow file reaches develop through a pull request, never by pushing to the branches directly
    expect(steps).toContainEqual(expect.stringContaining('gh pr create --base develop'));
    expect(steps).not.toContainEqual(expect.stringContaining('HEAD:main'));
    expect(steps).toContainEqual(expect.stringContaining('ci: add Datalogix workflows'));
    expect(nextSteps({ ...answers, language: 'pt-BR' }, { relay, results, state: APP_STATE })).toContainEqual(
      expect.stringContaining('ci: adiciona workflows da Datalogix'),
    );
    expect(steps).toContainEqual(expect.stringContaining('git switch develop'));
    expect(steps).toContainEqual(expect.stringContaining('release GitHub App'));

    // Run again on the repository it left: both branches exist and develop is the default
    branches.develop = branches.main;
    const state = { ...APP_STATE, defaultBranch: 'develop', releaseApp: true };
    const again = taskById(setupTasks(answers, { github, root, state, relay }), 'branches');
    expect((await again.run()).detail).toBe('unchanged');
    expect(nextSteps(answers, { relay, results: [], state })).not.toContainEqual(
      expect.stringContaining('release GitHub App'),
    );
  });

  test('warns about what the template replaces in the workflow file', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const answers = branchAnswers;
    await taskById(setupTasks(answers, { root, state: APP_STATE, relay }), 'workflowFile').run();
    const workflow = await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8');

    // The file setup wrote has no changes outside its inputs, so running it again warns about nothing
    const written = {
      ...APP_STATE,
      workflow,
      defaultBranch: 'develop',
      current: projectAnswers(parseInputs(workflow)),
    };
    expect(await setupWarnings(answers, { state: written })).toStrictEqual([]);
    const edited = { ...written, workflow: workflow.replace('jobs:', 'env:\n  FOO: bar\njobs:') };
    expect(await setupWarnings(answers, { state: edited })).toStrictEqual([
      '.github/workflows/datalogix.yml has changes outside its "with:" inputs: they will be replaced by the template',
    ]);
    // A comment above an input setup keeps is written back; one above no input is removed
    const commented = {
      ...written,
      workflow: workflow.replace(
        '      production-branch: main',
        '      # Deploys production\n      production-branch: main',
      ),
    };
    expect(await setupWarnings(answers, { state: commented })).toStrictEqual([]);
    const dangling = { ...written, workflow: `${workflow.trimEnd()}\n      # the end\n` };
    expect(await setupWarnings(answers, { state: dangling })).toStrictEqual([
      '.github/workflows/datalogix.yml has comments in its "with:" block that are not above an input it keeps: they are removed',
    ]);
    // A comment after a value setup writes is lost; after a value it keeps as it is, it stays
    const trailing = {
      ...written,
      workflow: workflow
        .replace('      deploy: forge', '      deploy: forge # Forge sites')
        .replace(/\n$/, '\n      php-version: "8.3" # server\n'),
    };
    expect(await setupWarnings(answers, { state: trailing })).toStrictEqual([
      '.github/workflows/datalogix.yml has comments after the values of deploy: setup rewrites them without',
    ]);
  });

  test('creates the development branch from the current default branch, where the latest work is', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub({
      branches: {
        master: { commit: { sha: 'b'.repeat(40) } },
        main: SHA,
      },
    });
    const state = { ...APP_STATE, defaultBranch: 'master' };
    await branchesTask(branchAnswers, { github, root, state, relay }).run();
    expect(github.calls).toContainEqual(['branch', 'develop', 'b'.repeat(40)]);
  });

  test('creates a renamed production branch from the former one, never from the development branch', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub({
      branches: {
        develop: { commit: { sha: 'd'.repeat(40) } },
        main: SHA,
      },
    });
    const state = { ...APP_STATE, defaultBranch: 'develop', productionBranchStatus: { name: 'main', exists: true } };
    const answers = { ...branchAnswers, productionBranch: 'production' };
    expect((await branchesTask(answers, { github, root, state, relay }).run()).detail).toBe('created production');
    expect(github.calls).toContainEqual(['branch', 'production', 'a'.repeat(40)]);
  });

  test('creates a branch from the former production branch collectState read, without reading it again', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub({ branches: { develop: { commit: { sha: 'd'.repeat(40) } } } });
    const read = [];
    const branch = github.branch;
    github.branch = async (name) => (read.push(name), branch(name));
    const state = {
      ...APP_STATE,
      defaultBranch: 'develop',
      productionBranchStatus: { name: 'main', exists: true, sha: 'f'.repeat(40) },
    };
    const answers = { ...branchAnswers, productionBranch: 'production' };
    await branchesTask(answers, { github, root, state, relay }).run();
    expect(github.calls).toContainEqual(['branch', 'production', 'f'.repeat(40)]);
    expect(read).not.toContain('main');
  });

  test('fails the Branches task when neither branch exists to start from', async () => {
    const state = { ...APP_STATE, defaultBranch: 'trunk' };
    const task = branchesTask(branchAnswers, { github: fakeGitHub(), root: '', state, relay });
    await expect(task.run()).rejects.toThrow('Neither develop nor main exists');
  });

  test('creates the production branch from the development branch on a first setup on it', async () => {
    // develop is already the default branch and there is no former production branch
    const github = fakeGitHub({ branches: { develop: { commit: { sha: 'd'.repeat(40) } } } });
    const state = { ...APP_STATE, defaultBranch: 'develop' };
    expect((await branchesTask(branchAnswers, { github, root: '', state, relay }).run()).detail).toBe('created main');
    expect(github.calls).toStrictEqual([['branch', 'main', 'd'.repeat(40)]]);
  });

  test('keeps the production branch protected when the ruleset follows the default branch away from it', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const branches = { main: SHA };

    const github = fakeGitHub({ branches });
    const state = { ...APP_STATE, ruleset: rulesetWith(['~DEFAULT_BRANCH']), releaseApp: true };
    const results = byTitle(
      await runResults(setupTasks(branchAnswers, { github, root, state, relay, probe: healthy })),
    );
    expect(results.Branches).toBe('created develop, develop is the default branch');
    expect(results.Ruleset).toBe('protects main');
    expect(github.calls).toContainEqual([
      'ruleset',
      7,
      {
        name: 'datalogix',
        target: 'branch',
        enforcement: 'active',
        bypass_actors: [],
        rules: [{ type: 'deletion' }],
        conditions: { ref_name: { include: ['refs/heads/main', '~DEFAULT_BRANCH'], exclude: [] } },
      },
    ]);

    // Without the release GitHub App, its release pull requests run no checks: requiring them would block every release
    const noApp = fakeGitHub({ branches });
    const withoutApp = setupTasks(branchAnswers, {
      github: noApp,
      root,
      state: { ...state, releaseApp: false },
      relay,
      probe: healthy,
    });
    expect(withoutApp.map((task) => task.title)).not.toContain('Ruleset');
    await runResults(withoutApp);
    expect(noApp.calls.filter(([name]) => name === 'ruleset')).toStrictEqual([]);
  });

  test('protects the production branch with the release GitHub App stored in the same run', async (t) => {
    const root = await folder(t, { 'app.private-key.pem': PEM }, 'setup-');
    const github = fakeGitHub({ branches: { main: SHA } });
    const answers = {
      ...branchAnswers,
      releaseAppClientId: 'Iv23li123',
      releaseAppKey: join(root, 'app.private-key.pem'),
    };
    const state = { ...APP_STATE, releaseApp: false, ruleset: rulesetWith(['~DEFAULT_BRANCH']) };

    const results = byTitle(await runResults(setupTasks(answers, { github, root, state, relay, probe: healthy })));
    expect(results['Release GitHub App']).toBe('stored as repository secrets');
    expect(results.Ruleset).toBe('protects main');
  });

  test('leaves the production branch out of the ruleset when storing the release GitHub App fails', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const key = join(root, 'app.private-key.pem');
    await writeFile(key, PEM);
    const github = fakeGitHub({
      branches: { main: SHA },
      setSecret: async () => {
        throw new Error('gh secret set: HTTP 403');
      },
    });
    const answers = { ...branchAnswers, releaseAppClientId: 'Iv23li123', releaseAppKey: key };
    const state = { ...APP_STATE, ruleset: rulesetWith(['~DEFAULT_BRANCH']) };

    const results = byTitle(await runResults(setupTasks(answers, { github, root, state, relay, probe: healthy })));
    expect(results['Release GitHub App']).toMatchObject({ ok: false, detail: 'gh secret set: HTTP 403' });
    expect(results.Ruleset).toBe('skipped: the release GitHub App secrets were not stored');
    expect(github.calls.filter(([name]) => name === 'ruleset')).toStrictEqual([]);
  });

  test('takes a former production branch out of the ruleset', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub({ branches: { main: SHA, develop: SHA, production: SHA } });
    const state = {
      ...APP_STATE,
      defaultBranch: 'develop',
      releaseApp: true,
      current: { ...APP_STATE.current, productionBranch: 'main' },
      productionBranchStatus: { name: 'main', exists: true, sha: SHA.commit.sha },
      ruleset: rulesetWith(['~DEFAULT_BRANCH', 'refs/heads/main', 'refs/heads/release/*']),
    };
    const answers = { ...branchAnswers, productionBranch: 'production' };
    const results = byTitle(await runResults(setupTasks(answers, { github, root, state, relay, probe: healthy })));
    expect(results.Ruleset).toBe('protects production, no longer protects main');
    expect(github.calls).toContainEqual([
      'ruleset',
      7,
      expect.objectContaining({
        conditions: {
          ref_name: { include: ['refs/heads/production', '~DEFAULT_BRANCH', 'refs/heads/release/*'], exclude: [] },
        },
      }),
    ]);
  });

  test('leaves the ruleset alone when it already protects the production branch', () => {
    const ruleset = rulesetWith(['~DEFAULT_BRANCH', 'refs/heads/main']);
    const state = { ...APP_STATE, defaultBranch: 'develop', releaseApp: true, ruleset };
    const titles = setupTasks(branchAnswers, { github: fakeGitHub(), root: '', state, relay }).map(
      (task) => task.title,
    );
    expect(titles).not.toContain('Ruleset');
  });

  test('makes the production branch the default branch again when the project leaves it', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const answers = { ...branchAnswers, branches: false, developmentBranch: undefined, productionBranch: undefined };
    const state = {
      ...APP_STATE,
      defaultBranch: 'develop',
      current: { deploy: 'forge', staging: true, productionBranch: 'main' },
      productionBranchStatus: { name: 'main', exists: true },
    };

    const tasks = setupTasks(answers, { github, root, state, relay, probe: healthy });
    const results = await runResults(tasks);
    expect(results.find((result) => result.id === 'defaultBranch').detail).toBe('main is the default branch again');
    expect(github.calls).toContainEqual(['default', 'main']);
    const workflow = await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8');
    expect(workflow).toContain('branches: [main]');
    expect(parseInputs(workflow)).not.toHaveProperty('production-branch');
    expect(nextSteps(answers, { relay, results, state })).not.toContainEqual(
      expect.stringContaining('the default branch again'),
    );
    // Pushes to develop no longer deploy: what is only there must reach main
    expect(nextSteps(answers, { relay, results, state })).toContainEqual(
      expect.stringContaining('gh pr create --base main --head develop'),
    );

    // When changing the default branch failed, the user does it by hand
    const failedDefault = results.map((result) => (result.id === 'defaultBranch' ? { ...result, ok: false } : result));
    expect(nextSteps(answers, { relay, results: failedDefault, state })).toContainEqual(
      expect.stringContaining('make main the default branch again'),
    );
  });

  test('keeps the former production branch in the ruleset when it could not become the default branch again', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub({
      setDefaultBranch: async () => {
        throw new Error('HTTP 403');
      },
    });
    const answers = { ...branchAnswers, branches: false, developmentBranch: undefined, productionBranch: undefined };
    const state = {
      ...APP_STATE,
      defaultBranch: 'develop',
      current: { deploy: 'forge', staging: true, productionBranch: 'main' },
      productionBranchStatus: { name: 'main', exists: true },
      ruleset: rulesetWith(['~DEFAULT_BRANCH', 'refs/heads/main']),
    };

    const results = byTitle(await runResults(setupTasks(answers, { github, root, state, relay, probe: healthy })));

    expect(results['Default branch'].ok).toBe(false);
    expect(results.Ruleset).toBe('skipped: main stays protected until it is the default branch again');
    expect(github.calls.filter(([name]) => name === 'ruleset')).toStrictEqual([]);

    // Once main is the default branch, ~DEFAULT_BRANCH protects it
    const restored = fakeGitHub();
    expect(
      byTitle(await runResults(setupTasks(answers, { github: restored, root, state, relay, probe: healthy }))).Ruleset,
    ).toBe('no longer protects main');
  });

  test('warns that turning staging or the deploy off removes the production branch', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const answers = { ...branchAnswers, staging: false, branches: undefined };
    const state = { ...APP_STATE, current: { deploy: 'forge', staging: true, productionBranch: 'main' } };
    expect(dropsProductionBranch(answers, state)).toBe(true);
    expect(dropsProductionBranch({ ...answers, staging: true }, state)).toBe(false);
    expect(dropsProductionBranch(answers, { ...state, current: { deploy: 'forge', productionBranch: null } })).toBe(
      false,
    );
    // Without a deploy no branch goes to production
    expect(dropsProductionBranch({ ...answers, deploy: 'none', staging: true }, state)).toBe(true);

    // The workflow file loses its production-branch input, and setup says so before applying
    const task = taskById(setupTasks(answers, { root, state, relay }), 'workflowFile');
    await task.run();
    const workflow = await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8');
    expect(parseInputs(workflow)).not.toHaveProperty('production-branch');
    expect(await setupWarnings(answers, { state })).toStrictEqual([
      'production-branch is removed: setup offers it only with a deploy and staging',
    ]);
    expect(await setupWarnings({ ...answers, staging: true }, { state })).toStrictEqual([]);
    expect(await setupWarnings({ ...answers, deploy: 'none', staging: true }, { state })).toStrictEqual([
      'production-branch is removed: setup offers it only with a deploy and staging',
    ]);
  });

  test('creates the labels and writes the workflow in the chosen language', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();

    for (const task of setupTasks(
      { ...noDeployAnswers, language: 'pt-BR' },
      { github, root, state: APP_STATE, relay },
    )) {
      await task.run();
    }
    expect(await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8')).toMatch(/\n {6}language: pt-BR\n/);
    expect(github.calls).toContainEqual(['label', 'claude', '1d76db', 'Claude implementa e abre um pull request']);

    // A language without fixed texts gets the English descriptions
    const other = fakeGitHub();
    for (const task of setupTasks(
      { ...noDeployAnswers, language: 'es' },
      { github: other, root, state: APP_STATE, relay },
    )) {
      await task.run();
    }
    expect(other.calls).toContainEqual(['label', 'claude', '1d76db', 'Claude implements it and opens a pull request']);
  });

  test('translates label descriptions that are still the default text, keeping the ones written by hand', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const state = {
      ...APP_STATE,
      labels: ['Claude', 'claude-plan', 'no-review', 'task', 'rollback'],
      labelDescriptions: {
        Claude: 'Claude implementa e abre um pull request',
        'claude-plan': 'Claude posts an implementation plan',
        'no-review': 'Skip it',
        rollback: 'Reverte o ambiente para a versão anterior',
        task: '',
      },
    };
    const labels = setupTasks({ ...noDeployAnswers, language: 'en' }, { github, root, state, relay }).find(
      (task) => task.title === 'Labels',
    );

    expect(await labels.run()).toBe('translated Claude, rollback');
    expect(github.calls).toStrictEqual([
      ['label description', 'Claude', 'Claude implements it and opens a pull request'],
      ['label description', 'rollback', 'Rolls the environment back to the previous release'],
    ]);
  });

  test('lists the labels it created', async () => {
    const github = fakeGitHub();
    const labels = setupTasks(noDeployAnswers, { github, root: '', state: APP_STATE, relay }).find(
      (task) => task.title === 'Labels',
    );
    expect(await labels.run()).toBe(`created ${LABELS.map((label) => label.name).join(', ')}`);
  });

  test('stores the release GitHub App secrets from the key file', async (t) => {
    const root = await folder(t, { 'app.private-key.pem': PEM }, 'setup-');
    const github = fakeGitHub({ branches: { develop: SHA, main: SHA } });
    const answers = {
      ...branchAnswers,
      releaseAppClientId: ' Iv23li123 ',
      releaseAppKey: join(root, 'app.private-key.pem'),
    };
    const state = { ...APP_STATE, defaultBranch: 'develop' };

    const task = taskById(setupTasks(answers, { github, root, state, relay }), 'releaseApp');
    expect(await task.run()).toBe('stored as repository secrets');
    expect(github.calls).toStrictEqual([
      ['secret', 'RELEASE_APP_CLIENT_ID', 'Iv23li123'],
      ['secret', 'RELEASE_APP_PRIVATE_KEY', PEM],
    ]);

    const results = [done('releaseApp', 'stored as repository secrets')];
    expect(nextSteps(answers, { relay, results, state })).not.toContainEqual(
      expect.stringContaining('release GitHub App'),
    );
  });

  test('lets GitHub Actions open the release pull requests without the App', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub({ branches: { develop: SHA, main: SHA } });
    const answers = { ...branchAnswers, releaseAppClientId: '' };
    const state = {
      ...APP_STATE,
      defaultBranch: 'develop',
      actionsPullRequests: { allowed: false, defaultPermissions: 'read' },
      canProtect: false,
    };

    const tasks = setupTasks(answers, { github, root, state, relay });
    expect(idsOf(tasks)).not.toContain('releaseApp');
    const task = tasks.find((item) => item.title === 'GitHub Actions pull requests');
    expect(await task.run()).toBe(
      'allowed to open and approve pull requests (bot approvals never count for the risk gate)',
    );
    expect(github.calls).toStrictEqual([['allow', 'read']]);

    const titles = (other) => setupTasks(answers, { github, root, state: other, relay }).map((item) => item.title);
    const allowed = { ...state, actionsPullRequests: { allowed: true, defaultPermissions: 'read' } };
    expect(titles(allowed)).not.toContain('GitHub Actions pull requests');
    // With the App, the App opens them
    expect(titles({ ...state, releaseApp: true })).not.toContain('GitHub Actions pull requests');

    // On a plan without rulesets the App would change nothing, and protect cannot run
    const steps = nextSteps(answers, { relay, results: [], state });
    expect(steps).not.toContainEqual(expect.stringContaining('release GitHub App'));
    expect(steps.at(-1)).toContain('Private repository on GitHub Free');
    expect(steps).not.toContainEqual(expect.stringContaining('workflows#v3 protect'));
  });

  test('explains how to allow GitHub Actions pull requests when the repository setting cannot be changed', async () => {
    const denied = new Error('HTTP 409: blocked by the organization');
    const github = fakeGitHub({
      branches: { develop: SHA, main: SHA },
      allowActionsPullRequests: async () => {
        throw denied;
      },
    });
    const state = {
      ...APP_STATE,
      defaultBranch: 'develop',
      actionsPullRequests: { allowed: false, defaultPermissions: 'read' },
    };
    const task = setupTasks({ ...branchAnswers, releaseAppClientId: '' }, { github, root: '', state, relay }).find(
      (item) => item.title === 'GitHub Actions pull requests',
    );
    const error = await task.run().catch((caught) => caught);
    expect(error.message).toBe(
      'could not allow GitHub Actions to open pull requests; allow it in the organization settings (Actions > General) first',
    );
    expect(error.cause).toBe(denied);
  });

  test('registers the Sentry signing secret under the sentry provider', async () => {
    vi.mocked(registerSecret).mockResolvedValueOnce(undefined);
    const answers = { repository: 'datalogix/app', deploy: 'none', codeOwners: '@ana', monitoring: 'sentry' };
    const task = setupTasks(
      { ...answers, incidents: true, webhookSecret: 'client-secret' },
      { github: fakeGitHub(), root: '', state: APP_STATE, relay },
    ).find((candidate) => candidate.id === 'monitoringRelay');
    await task.run();
    expect(vi.mocked(registerSecret)).toHaveBeenLastCalledWith(relay, 'sentry', 'datalogix/app', 'client-secret');
  });

  test('registers the signing secret in the relay only with incidents and a secret', () => {
    const ids = (answers) =>
      idsOf(
        setupTasks({ ...noDeployAnswers, ...answers }, { github: fakeGitHub(), root: '', state: APP_STATE, relay }),
      );
    expect(ids({ incidents: true, webhookSecret: 'whsec' })).toContain('monitoringRelay');
    expect(ids({ incidents: true, webhookSecret: '  ' })).not.toContain('monitoringRelay');
    expect(ids({ incidents: false, webhookSecret: 'whsec' })).not.toContain('monitoringRelay');
  });

  test('registers the trimmed signing secret in the relay', async () => {
    const answers = { ...noDeployAnswers, incidents: true, webhookSecret: ' whsec ' };
    const tasks = setupTasks(answers, { github: fakeGitHub(), root: '', state: APP_STATE, relay });
    expect(await taskById(tasks, 'monitoringRelay').run()).toBe('registered datalogix/app');
    expect(registerSecret).toHaveBeenCalledWith(relay, 'nightwatch', 'datalogix/app', 'whsec');
  });

  test('creates the environments without the deploy hooks left empty and says deploys fail until they are set', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub();
    const answers = {
      repository: 'datalogix/app',
      deploy: 'forge',
      domain: 'example.com',
      staging: true,
      stagingDomain: 'dev.example.com',
      healthPath: '/up',
      productionHook: '',
      stagingHook: 'https://forge.laravel.com/hook/2',
      monitoringMarkers: false,
      solo: true,
      codeOwners: '@ana',
    };

    for (const task of setupTasks(answers, { github, root, state: APP_STATE, relay, probe: healthy })) await task.run();
    expect(github.calls.filter(([name]) => name === 'secret')).toStrictEqual([
      ['secret', 'DEPLOY_HOOK', 'https://forge.laravel.com/hook/2', 'staging'],
    ]);

    const hookStep = (state) =>
      nextSteps(answers, { relay, results: [], state }).find((step) => step.includes('until the deploy hook is set'));
    expect(hookStep(APP_STATE)).toContain('production');
    expect(hookStep(APP_STATE)).not.toContain('staging');
    // A hook already set stays as it is
    const environments = { ...APP_STATE.environments, production: environment() };
    expect(hookStep({ ...APP_STATE, environments })).toBe(undefined);
  });

  test('allows merge commits for the release pull requests, or tells to', async () => {
    const github = fakeGitHub();
    const state = { ...APP_STATE, repo: { ...APP_STATE.repo, allow_merge_commit: false } };
    const tasks = setupTasks(branchAnswers, { github, root: '', state, relay, probe: healthy });
    const merge = tasks.find((task) => task.id === 'mergeCommits');
    expect(await merge.run()).toBe('allowed, for the release pull requests');
    expect(github.calls).toContainEqual(['merge commits']);

    const steps = (results) => nextSteps(branchAnswers, { relay, results, state });
    expect(steps([done('mergeCommits', 'allowed')]).join('\n')).not.toContain('Allow merge commits');
    expect(steps([failed('mergeCommits', 'HTTP 403')]).join('\n')).toContain('Allow merge commits');
    // Unknown without admin access, and nothing to do with a single branch
    expect(idsOf(setupTasks(branchAnswers, { github, root: '', state: APP_STATE, relay }))).not.toContain(
      'mergeCommits',
    );
    expect(idsOf(setupTasks({ ...branchAnswers, branches: false }, { github, root: '', state, relay }))).not.toContain(
      'mergeCommits',
    );
  });

  test('tells what to check when a health URL does not answer 200', async () => {
    const answers = { ...branchAnswers, branches: false };
    const healthOf = async (status) => {
      const probe = async (url) => (url.includes('staging') ? status : 200);
      const tasks = setupTasks(answers, { github: fakeGitHub(), root: '', state: APP_STATE, relay, probe });
      const [result] = await runResults([taskById(tasks, 'healthUrls')]);
      const steps = nextSteps(answers, { relay, results: [result], state: APP_STATE });
      return [result.detail, steps];
    };

    const [detail, steps] = await healthOf(401);
    expect(detail).toBe('production 200, staging 401');
    const step = steps.find((text) => text.includes('https://staging.app.example.com/up'));
    expect(step).toContain('answers 401, so every deploy to it is rolled back');
    expect(steps.join('\n')).not.toContain('https://app.example.com/up answers');

    // A URL that does not answer at all
    const [silent, silentSteps] = await healthOf(null);
    expect(silent).toBe('production 200, staging no answer');
    expect(silentSteps.find((text) => text.includes('https://staging.app.example.com/up'))).toContain(
      'answers nothing, so every deploy to it is rolled back',
    );
  });
});

describe('next steps', () => {
  test('tells that protect drops the code owners of a project now maintained alone, not its older approvals', () => {
    const team = rulesetBody(Object.values(PROJECT_CHECKS), { codeOwners: true });
    Object.assign(team.rules.find((rule) => rule.type === 'pull_request').parameters, {
      dismiss_stale_reviews_on_push: false,
      require_last_push_approval: false,
    });
    const protect = (solo) =>
      nextSteps(
        { ...noDeployAnswers, solo, securityReview: true, riskGate: true },
        { relay, results: [], state: { ...APP_STATE, ruleset: team } },
      ).find((step) => step.includes('run protect again'));
    expect(protect(true)).toContain('requires code owner approval, but you work alone');
    expect(protect(true)).not.toContain('keeps code owner approvals of older commits');
    expect(protect(false)).toContain('keeps code owner approvals of older commits');
  });

  test('deploys to staging unless the answers or the workflow file turn it off', () => {
    expect(environmentsOf({ deploy: 'forge', staging: true })).toStrictEqual(['production', 'staging']);
    // A workflow file without the staging input keeps project.yml's default, on
    expect(environmentsOf({ deploy: 'forge' })).toStrictEqual(['production', 'staging']);
    expect(environmentsOf({ deploy: 'forge', staging: false })).toStrictEqual(['production']);
    expect(environmentsOf({ deploy: 'none', staging: true })).toStrictEqual([]);
  });

  test('creates no staging environment for answers that never turned staging on', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const answers = {
      repository: 'datalogix/app',
      deploy: 'forge',
      domain: 'app.example.com',
      healthPath: '/up',
      productionHook: 'https://forge.laravel.com/hook/1',
      incidents: false,
      solo: true,
      codeOwners: '@ana',
    };
    // The questions skip it, so setup does not deploy it, while the workflow file's default does
    expect(answeredEnvironments(answers)).toStrictEqual(['production']);
    expect(answeredEnvironments({ ...answers, staging: true })).toStrictEqual(['production', 'staging']);
    const titles = setupTasks(answers, { github: fakeGitHub(), root, state: APP_STATE, relay, probe: healthy }).map(
      (task) => task.title,
    );
    expect(titles).toContain('Environment production');
    expect(titles).not.toContain('Environment staging');
    expect(nextSteps(answers, { relay, results: [], state: APP_STATE }).join('\n')).not.toContain('staging');
  });

  test('commits only the files the tasks changed', () => {
    const answers = { ...noDeployAnswers, databaseCheck: true };
    const commit = (results) =>
      nextSteps(answers, { relay, results, state: APP_STATE }).find((step) => step.startsWith('Commit'));

    expect(
      commit([done('workflowFile', 'unchanged'), done('codeOwners', 'updated'), failed('healthCheck', 'failed')]),
    ).toContain('git add .github/CODEOWNERS &&');
    expect(commit([done('workflowFile', 'unchanged')])).toBe(undefined);
    // The stack's files go along: the provider the health check task changed
    expect(
      commit([
        done('workflowFile', 'unchanged'),
        done('healthCheck', 'database check added to app/Providers/AppServiceProvider.php'),
      ]),
    ).toContain('git add app/Providers/AppServiceProvider.php &&');
  });

  test('opens a pull request for the workflow file when the default branch is protected', () => {
    const answers = { ...noDeployAnswers };
    const results = [done('workflowFile', 'updated')];
    const commit = (state) => nextSteps(answers, { relay, results, state }).find((step) => step.startsWith('Commit'));
    expect(commit({ ...APP_STATE, ruleset: { id: 7 } })).toMatch(/^Commit and open a pull request to main:/);
    expect(commit({ ...APP_STATE, ruleset: { id: 7 } })).toContain('gh pr create --base main --fill');
    expect(commit(APP_STATE)).toMatch(/^Commit and push:/);
    // Running setup again updates the file it created before
    expect(commit(APP_STATE)).toContain('ci: update Datalogix workflows');
    expect(
      nextSteps({ ...answers, language: 'pt-BR' }, { relay, results, state: APP_STATE }).find((step) =>
        step.startsWith('Commit'),
      ),
    ).toContain('ci: atualiza workflows da Datalogix');
  });

  test('opens a pull request for the workflow file when only the default branch changed', async (t) => {
    const root = await tempRoot(t, 'setup-');
    // develop already exists; main, the default branch, becomes production
    const github = fakeGitHub({ branches: { main: SHA, develop: SHA } });
    const tasks = setupTasks(branchAnswers, { github, root, state: APP_STATE, relay, probe: healthy });
    const results = await runResults(tasks);
    expect(results.find((result) => result.id === 'branches').data).toStrictEqual({
      created: [],
      defaultChanged: true,
    });
    const steps = nextSteps(branchAnswers, { relay, results, state: APP_STATE });
    // The local branch is still main, now production: pushing it would deploy production
    expect(steps).toContainEqual(expect.stringContaining('gh pr create --base develop'));
    expect(steps).not.toContainEqual(expect.stringMatching(/&& git push\n|&& git push$/));
    expect(steps).toContainEqual(expect.stringContaining('git switch develop'));
  });

  test('says the pull request of the workflow file fails the security review', () => {
    const state = { ...APP_STATE, ruleset: rulesetBody(['pipeline / security / security']) };
    const results = [done('workflowFile', 'updated')];
    const pr = (answers) =>
      nextSteps({ ...branchAnswers, branches: false, ...answers }, { relay, results, state }).find((step) =>
        step.includes('open a pull request'),
      );
    expect(pr({})).toContain(
      'the security review fails: have a person review it, then an admin merges it past the check',
    );
    expect(pr({ securityReview: false })).not.toContain('security review fails');
  });

  test('tells to merge the pull request of the workflow file past the security review without a ruleset', () => {
    const branches = { ...done('branches'), data: { created: ['develop'], defaultChanged: true } };
    const results = [done('workflowFile', 'updated'), branches];
    const pr = nextSteps(branchAnswers, { relay, results, state: APP_STATE }).find((step) =>
      step.includes('open a pull request'),
    );
    expect(pr).toContain('the security review fails: have a person review it, then merge it.');
  });

  test('says nothing about the security review when the pull request leaves the workflow file as it is', () => {
    const state = { ...APP_STATE, ruleset: rulesetBody(['pipeline / security / security']) };
    const results = [done('workflowFile', 'unchanged'), done('codeOwners', 'updated')];
    const pr = nextSteps({ ...branchAnswers, branches: false }, { relay, results, state }).find((step) =>
      step.includes('open a pull request'),
    );
    expect(pr).toContain('git add .github/CODEOWNERS &&');
    expect(pr).not.toContain('security review');
  });

  test('asks to switch to the development branch only when the branches changed', async (t) => {
    const root = await tempRoot(t, 'setup-');
    const github = fakeGitHub({ branches: { main: SHA, develop: SHA } });
    const state = {
      ...APP_STATE,
      defaultBranch: 'develop',
      releaseApp: true,
      ruleset: rulesetWith(['~DEFAULT_BRANCH']),
    };

    const tasks = setupTasks(branchAnswers, { github, root, state, relay, probe: healthy });
    const results = await runResults(tasks);
    // Only the ruleset changed: the user already works on develop
    expect(results.find((result) => result.id === 'branches').detail).toBe('unchanged');
    expect(results.find((result) => result.title === 'Ruleset').detail).toBe('protects main');
    expect(nextSteps(branchAnswers, { relay, results, state })).not.toContainEqual(
      expect.stringContaining('git switch develop'),
    );
  });

  test('does not ask to work on the development branch when the Branches task failed', () => {
    const results = [failed('branches', 'HTTP 403')];
    expect(nextSteps(branchAnswers, { relay, results, state: APP_STATE })).not.toContainEqual(
      expect.stringContaining('git switch develop'),
    );
  });

  test('tells about the former production branch only when the default branch did not become it', () => {
    const answers = { ...branchAnswers, branches: false, developmentBranch: undefined, productionBranch: undefined };
    const leaving = {
      ...APP_STATE,
      defaultBranch: 'develop',
      current: { deploy: 'forge', staging: true, productionBranch: 'main' },
      productionBranchStatus: { name: 'main', exists: true },
    };
    const steps = (state) => nextSteps(answers, { relay, results: [], state });

    // Already the default branch: the Default branch task does not run and nothing is left to do
    const already = { ...leaving, defaultBranch: 'main' };
    expect(idsOf(setupTasks(answers, { root: '', state: already, relay }))).not.toContain('defaultBranch');
    expect(steps(already)).not.toContainEqual(expect.stringContaining('deploys to production'));
    expect(steps(already)).not.toContainEqual(expect.stringContaining('--head'));

    // Deleted: it cannot become the default branch again
    const gone = { ...leaving, productionBranchStatus: { name: 'main', exists: false } };
    expect(idsOf(setupTasks(answers, { root: '', state: gone, relay }))).not.toContain('defaultBranch');
    expect(steps(gone)).not.toContainEqual(expect.stringContaining('the default branch again'));
    expect(steps(gone)).toContainEqual(
      expect.stringContaining('main, the former production branch, no longer exists: develop, the default branch, now'),
    );
  });

  test('tells that staging deploys fail without a deploy hook only with staging', () => {
    const hookStep = (answers) =>
      nextSteps(
        { repository: 'datalogix/app', deploy: 'forge', productionHook: '', ...answers },
        { relay, results: [], state: APP_STATE },
      ).find((step) => step.includes('until the deploy hook is set'));
    expect(hookStep({ staging: false })).toContain('production');
    expect(hookStep({ staging: false })).not.toContain('staging');
    expect(hookStep({ staging: true, stagingHook: '' })).toContain('staging');
  });

  test('does not tell to set a deploy hook the deploy target gave', () => {
    const hookStep = (answers) =>
      nextSteps(
        { repository: 'datalogix/app', deploy: 'forge', staging: false, ...answers },
        { relay, results: [], state: APP_STATE },
      ).find((step) => step.includes('until the deploy hook is set'));
    expect(hookStep({})).toContain('production');
    expect(hookStep({ deployHooks: { production: 'https://forge.laravel.com/hook/1' } })).toBe(undefined);
  });

  test('tells how to set up Laravel Cloud for each environment', (t) => {
    onPlatform(t, 'linux');
    expect(leftByHand({ deploy: 'cloud', staging: true })).toContainEqual(expect.stringContaining('both environments'));
    // A single branch: staging deploys the default branch
    expect(leftByHand({ deploy: 'cloud', staging: true })).toContainEqual(
      expect.stringContaining('make staging track the default branch'),
    );
    expect(leftByHand({ deploy: 'cloud', staging: false })).toContainEqual(
      expect.stringContaining('for the environment'),
    );
  });

  test('tells Forge and Laravel Cloud which branch each environment deploys', () => {
    const steps = (deploy) => nextSteps({ ...branchAnswers, deploy }, { relay, results: [], state: APP_STATE });
    expect(steps('forge')).toContainEqual(expect.stringContaining('staging site on develop, production site on main'));
    expect(steps('cloud')).toContainEqual(
      expect.stringContaining('make staging track develop and production track main'),
    );
  });

  test('tells to make the health path answer 200 when it cannot read the health check', (t) => {
    onPlatform(t, 'linux');
    expect(leftByHand({ deploy: 'cloud', healthPath: '/up' })).toContainEqual(
      expect.stringContaining('/up answer 200'),
    );
  });

  test('tells to name the environments in Nightwatch with incidents or deploy markers', (t) => {
    onPlatform(t, 'linux');
    expect(leftByHand({ deploy: 'none', staging: false })).toContainEqual(
      expect.stringContaining('name the environments'),
    );
    const naming = (answers) =>
      leftByHand({ deploy: 'forge', staging: false, incidents: false, ...answers }).find((step) =>
        step.includes('name the environments'),
      );
    expect(naming({ monitoringMarkers: true })).toContain('production');
    expect(naming({ monitoringMarkers: false })).toBe(undefined);
  });

  test('names staging among the Nightwatch environments only with staging', (t) => {
    onPlatform(t, 'linux');
    const naming = (staging) =>
      leftByHand({ deploy: 'forge', staging }).find((step) => step.includes('name the environments'));
    expect(naming(true)).toContain('staging');
    expect(naming(false)).toContain('production');
    expect(naming(false)).not.toContain('staging');
  });

  test('tells to point the webhook to the relay until its signing secret is stored', (t) => {
    onPlatform(t, 'linux');
    const relayStep = (extra) => leftByHand({ deploy: 'none' }, extra).some((step) => step.includes('/nightwatch/'));
    expect(relayStep({ relayRegistered: true })).toBe(false);
    expect(relayStep({ relayRegistered: false })).toBe(true);
    expect(relayStep({ relayRegistered: true, results: [failed('monitoringRelay', 'not logged in')] })).toBe(true);
  });

  test('does not tell to point the webhook to the relay when its signing secret was just given', (t) => {
    onPlatform(t, 'linux');
    const relayStep = (webhookSecret) =>
      leftByHand({ deploy: 'none', webhookSecret }, { relayRegistered: false }).some((step) =>
        step.includes('/nightwatch/'),
      );
    expect(relayStep('')).toBe(true);
    expect(relayStep('whsec')).toBe(false);
  });

  test('tells when the Claude GitHub App may not reach the repository', () => {
    const step = (claudeApp) =>
      nextSteps(branchAnswers, { relay, results: [], state: { ...APP_STATE, claudeApp } })
        .filter((text) => text.includes('Claude GitHub App'))
        .join('\n');
    expect(step('all')).toBe('');
    expect(step('none')).toContain('Install the Claude GitHub App on datalogix');
    expect(step('selected')).toContain('add datalogix/app in its settings');
    expect(step(null)).toContain('gh auth refresh -s admin:org');
  });

  test('tells to run protect again when the layers change what the ruleset should require', () => {
    const state = {
      ...APP_STATE,
      ruleset: rulesetBody(['pipeline / tests / tests', 'pipeline / security / security', 'pipeline / gate / gate']),
    };
    const protect = (answers) =>
      nextSteps({ ...branchAnswers, ...answers }, { relay, results: [], state }).find((step) =>
        step.includes('run protect again'),
      );
    expect(protect({ securityReview: true, riskGate: true })).toBeUndefined();
    expect(protect({ securityReview: false, riskGate: true })).toContain(
      'still requires pipeline / security / security, which no longer runs',
    );
    const fewer = { ...state, ruleset: rulesetBody(['pipeline / tests / tests']) };
    expect(
      nextSteps({ ...branchAnswers, securityReview: true, riskGate: false }, { relay, results: [], state: fewer }).find(
        (step) => step.includes('run protect again'),
      ),
    ).toContain('does not require pipeline / security / security yet');
    // What check reports about the ruleset, setup says too
    const disabled = { ...state, ruleset: { ...state.ruleset, enforcement: 'disabled' } };
    expect(
      nextSteps(
        { ...branchAnswers, securityReview: true, riskGate: true },
        { relay, results: [], state: disabled },
      ).find((step) => step.includes('run protect again')),
    ).toContain('the ruleset is disabled, so nothing is enforced');
  });

  test('reads the layers setup does not ask about from the workflow file for the ruleset', () => {
    const state = {
      ...APP_STATE,
      current: { ...APP_STATE.current, tests: false },
      ruleset: rulesetBody(['pipeline / security / security', 'pipeline / gate / gate']),
    };

    const steps = nextSteps({ ...branchAnswers, securityReview: true, riskGate: true }, { relay, results: [], state });

    expect(steps).not.toContainEqual(expect.stringContaining('run protect again'));
  });

  test('tells to protect the branches only when there is no ruleset yet', () => {
    const answers = { ...branchAnswers, branches: false, securityReview: true, riskGate: true };
    const protect = (state, extra = {}) =>
      nextSteps({ ...answers, ...extra }, { relay, results: [], state }).filter((step) =>
        step.includes('workflows#v3 protect'),
      );

    expect(protect(APP_STATE)).toStrictEqual([
      expect.stringMatching(/^After the first pull request shows its checks, protect the default branch:/),
    ]);
    // Run again on a project whose ruleset is already right: nothing to protect
    const right = { ...APP_STATE, ruleset: rulesetBody(Object.values(PROJECT_CHECKS)) };
    expect(protect(right)).toStrictEqual([]);
    // A project that is no longer maintained alone needs the code owners' approval
    expect(protect(right, { solo: false })).toStrictEqual([
      expect.stringContaining('the ruleset does not require code owner approval yet'),
    ]);
    const team = { ...APP_STATE, ruleset: rulesetBody(Object.values(PROJECT_CHECKS), { codeOwners: true }) };
    expect(protect(team, { solo: false })).toStrictEqual([]);
  });

  test('tells to protect both branches when the project has two', () => {
    const protect = nextSteps(branchAnswers, { relay, results: [], state: APP_STATE }).find((step) =>
      step.includes('workflows#v3 protect'),
    );
    expect(protect).toMatch(/^After the first pull request shows its checks, protect the branches:/);
  });

  test('names the Inspector keys in the next steps and does not ask to name its environments', () => {
    const answers = { repository: 'datalogix/app', deploy: 'none', incidents: true, monitoring: 'inspector' };
    const steps = nextSteps(answers, { relay, relayRegistered: false, results: [], state: APP_STATE });
    expect(steps).toContainEqual(expect.stringContaining('/inspector/datalogix/app'));
    expect(steps).toContainEqual(expect.stringContaining('store its application keys'));
    expect(steps).not.toContainEqual(expect.stringContaining('name the environments'));
    expect(steps).toContainEqual(expect.stringContaining('composer require inspector-apm/inspector-laravel'));
    expect(
      nextSteps(answers, { relay, relayRegistered: false, results: [], state: { ...APP_STATE, inspector: true } }),
    ).not.toContainEqual(expect.stringContaining('composer require inspector-apm/inspector-laravel'));
  });
});

describe('setup command', () => {
  test('turns problems as issues off without a monitoring service', async (t) => {
    const root = await folder(t, { artisan: '' }, 'setup-');
    const { incidents, ...flags } = setupFlags;
    expect(incidents).toBe(false);
    expect(await setup(setupContext(root, setupGitHub(), { ...flags, monitoring: 'none' }))).toBe(0);
    const inputs = parseInputs(await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8'));
    expect([inputs.monitoring, inputs.incidents]).toStrictEqual(['none', 'false']);
  });

  test('runs setup without questions and fails when a task fails', async (t) => {
    const root = await folder(t, { artisan: '' }, 'setup-');
    const ctx = (github) => setupContext(root, github);
    // An app reads whether GitHub Actions can open the release pull requests, even before it has two branches
    const read = [];
    const github = setupGitHub({ workflowPermissions: async () => (read.push('workflowPermissions'), null) });
    expect(await setup(ctx(github))).toBe(0);
    expect(read).toStrictEqual(['workflowPermissions']);
    expect(await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8')).toContain('project.yml@v3');

    const failing = setupGitHub({
      createLabel: async () => {
        throw new Error('HTTP 403');
      },
    });
    expect(await setup(ctx(failing))).toBe(1);
  });

  test('asks for the repository starting from the empty state main gives it', async (t) => {
    const root = await folder(t, { artisan: '' }, 'setup-');
    const { repo, ...flags } = setupFlags;
    prompts.answer = repo;
    expect(await setup({ ...setupContext(root, setupGitHub(), flags), state: EMPTY_STATE })).toBe(0);
    expect(prompts.asked.map((options) => options.message)).toStrictEqual([
      expect.stringContaining('GitHub repository'),
    ]);
  });

  test('changes nothing when the changes are not confirmed', async (t) => {
    const root = await folder(t, { artisan: '' }, 'setup-');
    const github = setupGitHub();
    prompts.answer = false;
    expect(await setup(setupContext(root, github, { ...setupFlags, yes: false, kind: 'app' }))).toBe(1);
    expect(prompts.asked.at(-1).message).toBe('Apply these changes?');
    await expect(readFile(join(root, '.github/workflows/datalogix.yml'))).rejects.toThrow(/ENOENT/);
    expect(github.calls).toStrictEqual([]);
  });

  test('passes the workflow file along with the chosen stack', async (t) => {
    const project = await renderProjectWorkflow({ deploy: 'none' });
    const root = await folder(t, { artisan: '', '.github/workflows/datalogix.yml': project }, 'setup-');
    const chosen = await chooseStack({ root, flags: { kind: 'app' } });
    expect([chosen.label, chosen.workflow]).toStrictEqual(['Laravel app', project]);
    expect((await chooseStack({ root, flags: { yes: true } })).workflow).toBe(project);
  });

  test('refuses to set a folder up as another kind than its workflow file', async (t) => {
    const project = await renderProjectWorkflow({ deploy: 'none' });
    const root = await folder(t, { artisan: '', '.github/workflows/datalogix.yml': project }, 'setup-');
    await expect(chooseStack({ root, flags: { kind: 'package' } })).rejects.toThrow(
      '.github/workflows/datalogix.yml calls the project workflow: setup cannot set this folder up as a Laravel package',
    );
  });

  test('does not ask the kind when the workflow file leaves a single choice', async (t) => {
    const project = await renderProjectWorkflow({ deploy: 'none' });
    const root = await folder(t, { artisan: '', '.github/workflows/datalogix.yml': project }, 'setup-');
    // Without --yes or flags: Laravel package is not offered, so no question is left to ask
    expect((await chooseStack({ root, flags: {} })).label).toBe('Laravel app');
    expect(prompts.asked).toStrictEqual([]);
  });

  test('refuses a folder no stack recognizes, unless --stack or --kind says what it is', async (t) => {
    const root = await folder(t, { Gemfile: '', Rakefile: '' }, 'setup-');
    for (const flags of [{}, { yes: true }]) {
      await expect(chooseStack({ root, flags })).rejects.toThrow('This folder is not a Laravel app or package');
    }
    expect(prompts.asked).toStrictEqual([]);
    expect((await chooseStack({ root, flags: { kind: 'package' } })).label).toBe('Laravel package');
    expect((await chooseStack({ root, flags: { stack: 'laravel' } })).label).toBe('Laravel app');
  });

  test('asks whether a JavaScript folder is an app or a library, starting from the detected one', async (t) => {
    const library = await folder(t, { 'package.json': '{"name": "lib"}' }, 'setup-');
    prompts.answer = 'JavaScript package';
    expect((await chooseStack({ root: library, flags: {} })).label).toBe('JavaScript package');
    expect(prompts.asked).toMatchObject([{ initialValue: 'JavaScript package' }]);
    expect(prompts.asked[0].options.map((option) => option.value)).toStrictEqual([
      'JavaScript app',
      'JavaScript package',
    ]);
    const app = await folder(t, { 'package.json': '{"dependencies": {"next": "^16"}}' }, 'setup-');
    expect((await chooseStack({ root: app, flags: { yes: true } })).label).toBe('JavaScript app');
  });

  test('asks the kind, starting from the detected one, when the folder has no workflow file', async (t) => {
    const root = await folder(t, { artisan: '' }, 'setup-');
    prompts.answer = 'Laravel package';
    expect((await chooseStack({ root, flags: {} })).label).toBe('Laravel package');
    expect(prompts.asked).toMatchObject([{ initialValue: 'Laravel app' }]);
    expect(prompts.asked[0].options.map((option) => option.value)).toStrictEqual(['Laravel app', 'Laravel package']);
  });

  test('takes the kind of the stack --stack names, and hints at --stack js for a PHP folder with package.json', async (t) => {
    // A Nuxt app whose composer.json has PHP code (and a PHP entry point) is detected as PHP
    const nuxt = JSON.stringify({ devDependencies: { nuxt: '^4' } });
    const composer = JSON.stringify({ autoload: { 'psr-4': { 'Acme\\': 'src/' } } });
    const root = await folder(t, { 'package.json': nuxt, 'composer.json': composer, 'public/index.php': '' }, 'setup-');
    expect((await chooseStack({ root, flags: { yes: true } })).label).toBe('PHP app');
    // --stack js alone: package.json decides the kind, not the PHP detection
    expect((await chooseStack({ root, flags: { stack: 'js' } })).label).toBe('JavaScript app');
    const library = await folder(t, { 'package.json': '{}', 'composer.json': composer }, 'setup-');
    expect((await chooseStack({ root: library, flags: { stack: 'js' } })).label).toBe('JavaScript package');
    // --kind still wins
    expect((await chooseStack({ root, flags: { stack: 'js', kind: 'package' } })).label).toBe('JavaScript package');

    prompts.answer = 'PHP package';
    await chooseStack({ root: library, flags: {} });
    expect(prompts.asked.at(-1).message).toContain('a JavaScript project? run setup with --stack js');
  });
});

test('sets a Next app up with stack js and Sentry, not deployed by the workflows', async (t) => {
  const manifest = { dependencies: { next: '^16' }, scripts: { 'test:e2e': 'playwright test' } };
  const root = await folder(t, { 'package.json': JSON.stringify(manifest) }, 'setup-');
  const { monitoring, ...flags } = setupFlags;
  expect([flags.deploy, monitoring]).toStrictEqual(['none', 'nightwatch']);
  prompts.answer = false;
  // Only the end-to-end tests question is left without a flag
  expect(
    await setup(
      setupContext(root, setupGitHub(), { ...flags, yes: false, monitoring: 'sentry', stack: 'js', kind: 'app' }),
    ),
  ).toBe(1);
  expect(prompts.asked.map((options) => options.message)).toStrictEqual([
    expect.stringContaining('Run the end-to-end tests (test:e2e) in the tests?'),
    'Apply these changes?',
  ]);

  expect(await setup(setupContext(root, setupGitHub(), { ...flags, monitoring: 'sentry' }))).toBe(0);
  const inputs = parseInputs(await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8'));
  expect(inputs).toMatchObject({ stack: 'js', monitoring: 'sentry', incidents: 'false' });
  expect(inputs.deploy).toBe(undefined);
});

test('sets a Symfony app up with stack php and Sentry, detected from the folder', async (t) => {
  const composer = { type: 'project', require: { 'symfony/framework-bundle': '^8.0' } };
  const root = await folder(
    t,
    { 'composer.json': JSON.stringify(composer), 'bin/console': '', 'config/routes.yaml': 'controllers: {}\n' },
    'setup-',
  );
  expect(await setup(setupContext(root, setupGitHub(), { ...setupFlags, monitoring: 'sentry' }))).toBe(0);
  const inputs = parseInputs(await readFile(join(root, '.github/workflows/datalogix.yml'), 'utf8'));
  expect(inputs).toMatchObject({ stack: 'php', monitoring: 'sentry', incidents: 'false' });
  expect(inputs.deploy).toBe(undefined);
});

test("tells to install Sentry's SDK of the framework, and checks for it", async () => {
  const jsApp = (await import('../stacks/js/app.js')).default;
  const state = { ...APP_STATE, framework: 'nuxt', sentry: false };
  const steps = jsApp.setup.nextSteps(
    { repository: 'datalogix/app', monitoring: 'sentry', incidents: true },
    { relay, results: [], state },
  );
  expect(steps).toContainEqual(expect.stringContaining('npx @sentry/wizard@latest -i nuxt'));
  expect(steps).not.toContainEqual(expect.stringContaining('NIGHTWATCH_TOKEN'));

  // A single-page app: Sentry has no wizard for it, so the package to install
  const vue = jsApp.setup.nextSteps(
    { repository: 'datalogix/app', monitoring: 'sentry', incidents: true },
    { relay, results: [], state: { ...APP_STATE, framework: 'vue', sentry: false } },
  );
  expect(vue).toContainEqual(expect.stringContaining('npm install @sentry/vue'));
});

test('suggests /health.json as the health path of a single-page app or a static Nuxt app, /api/health for Next and Nuxt', async () => {
  const jsApp = (await import('../stacks/js/app.js')).default;
  const step = jsApp.setup.steps().find((candidate) => candidate.id === 'healthPath');
  const initial = async (framework) => {
    await step.ask({ header: '', answers: {}, ctx: { state: { ...APP_STATE, framework } } });
    return prompts.asked.at(-1).initialValue;
  };
  expect(await initial('vue')).toBe('/health.json');
  expect(await initial('react')).toBe('/health.json');
  expect(await initial('next')).toBe('/api/health');
  expect(await initial('nuxt')).toBe('/api/health');
  // A Nuxt app built with nuxt generate has no server either
  await step.ask({ header: '', answers: {}, ctx: { state: { ...APP_STATE, framework: 'nuxt', staticBuild: true } } });
  expect(prompts.asked.at(-1).initialValue).toBe('/health.json');
});
