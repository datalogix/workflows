import { DEFAULT_LANGUAGE, V2_LANGUAGE } from '../../lib/claude.js';
import { layerOn, offByDefault } from '../../lib/state.js';
import { TOOL_INPUTS, toolAnswers, toolInputs } from '../../lib/tools.js';
import {
  afterInputs,
  callsOlderMajor,
  flagOf,
  hasJob,
  parseInputs,
  listOf,
  scalar,
  stackOf,
  templateBase,
  inputLeadComments,
  withInputs,
  withoutEvents,
  withoutJob,
} from '../../lib/workflow-file.js';

// The workflow file of a package calls package.yml, at the same path as a project's
export const PACKAGE_REF = 'datalogix/workflows/.github/workflows/package.yml@v3';

// The jobs of a v2 package's workflow file that called package-claude.yml and package-release.yml: setup moves their
// inputs into the pipeline job (v3), and drops them
export const V2_CLAUDE_JOB = 'claude';
export const V2_RELEASE_JOB = 'release';

// The Claude layers and the risk gate of a package, by answer and input (the layers question), with the defaults of
// project.yml: the Claude layers on (fix-ci and fix-security run with claude), the risk gate off
export const PACKAGE_LAYERS = {
  claude: 'claude',
  review: 'review',
  securityReview: 'security-review',
  riskGate: 'risk-gate',
  fixCi: 'fix-ci',
  fixSecurity: 'fix-security',
};
// The layers that run Claude, with its token, App and labels; the risk gate needs none of them
const CLAUDE_LAYERS = ['claude', 'review', 'securityReview'];

// The defaults of v2 that v3 changed (the Claude layers it turns on, the language): setup writes them when it moves a
// file to v3, so moving changes nothing
const V2_DEFAULTS = {
  claude: 'false',
  review: 'false',
  'security-review': 'false',
  'fix-security': 'false',
  language: V2_LANGUAGE,
};

// The events of examples/package.yml that run each layer, beyond pull_request, which every layer and the tests
// share: the file keeps those of the layers that are on
export const LAYER_EVENTS = {
  claude: ['issues', 'issue_comment', 'pull_request_review_comment', 'pull_request_review'],
  review: [],
  securityReview: [],
  riskGate: ['pull_request_review'],
};

/** The events of examples/package.yml that no layer of the answers needs. */
const unusedEvents = (a) => {
  const used = new Set(Object.entries(LAYER_EVENTS).flatMap(([answer, events]) => (layerOn(a, answer) ? events : [])));
  return [...new Set(Object.values(LAYER_EVENTS).flat())].filter((event) => !used.has(event));
};

/** Whether the answers turn on any Claude layer. */
export const claudeOn = (a) => CLAUDE_LAYERS.some((answer) => a?.[answer] !== false);

/**
 * Answers implied by the inputs of a package's pipeline job: its stack, the tests it turns off, the public API check,
 * the package.json scripts (js), its lint and test tools, the layers it turns off (on unless the input is false), the
 * releases and the team language.
 */
export function packageAnswers(inputs) {
  return {
    stack: stackOf(inputs),
    tests: flagOf(inputs.tests),
    coverage: flagOf(inputs.coverage),
    ...Object.fromEntries(Object.entries(PACKAGE_LAYERS).map(([answer, input]) => [answer, flagOf(inputs[input])])),
    keepFindings: flagOf(inputs['security-keep-findings']),
    // As written: the scripts compare them exactly, so check can tell a value they reject
    securityApprovalOn: scalar(inputs['security-approval-on']) || 'none',
    fixSecurityOn: scalar(inputs['fix-security-on']) || 'high',
    updateStacked: scalar(inputs['update-stacked'])?.toLowerCase() === 'true',
    release: scalar(inputs.release)?.toLowerCase() === 'true',
    language: scalar(inputs.language) || DEFAULT_LANGUAGE,
    extraInstructions: scalar(inputs['extra-instructions']),
    apiCheck: scalar(inputs['api-check'])?.toLowerCase() === 'true',
    drafts: flagOf(inputs.drafts),
    js: flagOf(inputs.js),
    typecheck: flagOf(inputs.typecheck),
    jsTests: flagOf(inputs['js-tests']),
    // As written, lowercase (expressions compare them ignoring case); SQLite only without the input, and null for a
    // value setup cannot read (not a JSON list, an expression), which it then keeps as it is
    databases:
      inputs.database === undefined
        ? ['sqlite']
        : (listOf(inputs.database)?.map((database) => String(database).toLowerCase()) ?? null),
    ...toolAnswers(inputs),
  };
}

/** The databases a Laravel package's tests can run on (laravel-package-tests' database input). */
export const PACKAGE_DATABASES = ['sqlite', 'postgres', 'mysql', 'mariadb'];

/** Whether the databases of the tests are package.yml's default, SQLite only, which is not written. */
const sqliteOnly = (databases) => databases.length === 1 && databases[0] === 'sqlite';

/**
 * The inputs of a v2 package's claude and release jobs, as pipeline inputs of v3: the defaults of v2 that v3 changed
 * stay unless the file set them (V2_DEFAULTS), the release job turns releases on, and the inputs only those jobs had
 * (tests-result, the release job's stack) are dropped.
 */
export function v2Inputs(workflow = '') {
  if (!callsOlderMajor(workflow, PACKAGE_REF)) return {};
  const claude = parseInputs(workflow, V2_CLAUDE_JOB);
  const release = parseInputs(workflow, V2_RELEASE_JOB);
  delete claude['tests-result'];
  delete release.stack;
  return { ...V2_DEFAULTS, ...release, ...claude, ...(hasJob(workflow, V2_RELEASE_JOB) ? { release: 'true' } : {}) };
}

/** packageAnswers of a whole workflow file: its pipeline job's inputs, over those of the claude and release jobs of v2. */
export function workflowAnswers(inputs, workflow = '') {
  return packageAnswers({ ...v2Inputs(workflow), ...inputs });
}

/** The example package workflow up to its inputs, with only the events of the layers that are on. */
export async function packageTemplate(branch, layers = {}) {
  return withoutEvents(await templateBase(branch, null, 'package.yml'), unusedEvents(layers));
}

/** The inputs of the layers, the releases and the language that setup writes: only those off their default. */
function layerInputs(answers) {
  const inputs = [];
  for (const [answer, input] of Object.entries(PACKAGE_LAYERS)) {
    // Only a layer off package.yml's default is written: false for most, true for the risk gate (offByDefault)
    if (answers[answer] === offByDefault(answer)) inputs.push([input, String(answers[answer])]);
  }
  // A solo maintainer cannot approve their own pull requests: the risk gate counts them as one approval
  if (answers.riskGate === true && answers.solo === true) inputs.push(['count-author', 'true']);
  return inputs;
}

// The inputs of the layers question
const LAYER_MANAGED = [...Object.values(PACKAGE_LAYERS), 'count-author'];

/**
 * A package's workflow file: examples/package.yml with the events of the layers that are on, and the pipeline job with
 * the lint, test, package.json scripts, public API, layers, releases and language inputs of the answers and every
 * other input of the existing file. A v2 file's claude and release jobs become inputs of the pipeline job (v2Inputs)
 * and are dropped; what else follows the pipeline job is kept.
 */
export async function renderPackageWorkflow(existing = '', branch = 'main', answers = {}) {
  const current = { ...v2Inputs(existing), ...parseInputs(existing) };
  // laravel is the default of package.yml: only another stack is written
  const stack = answers.stack && answers.stack !== 'laravel' ? { stack: answers.stack } : {};
  // Each group is managed once its question was answered; otherwise the file's values stay
  const answered = Object.keys(PACKAGE_LAYERS).some((answer) => answers[answer] !== undefined);
  const managed = [
    ...(answers.stack ? ['stack'] : []),
    ...(answers.apiCheck === undefined ? [] : ['api-check']),
    ...(answers.drafts === undefined ? [] : ['drafts']),
    ...(answers.js === undefined ? [] : ['js']),
    ...(answers.typecheck === undefined ? [] : ['typecheck']),
    ...(answers.jsTests === undefined ? [] : ['js-tests']),
    ...(answers.databases === undefined ? [] : ['database']),
    ...(answered ? LAYER_MANAGED : []),
    ...(answers.release === undefined ? [] : ['release']),
    ...(answers.language === undefined ? [] : ['language']),
    ...TOOL_INPUTS,
  ];
  const kept = Object.entries(current).filter(([key]) => !managed.includes(key));
  const language = answers.language?.trim();
  const inputs = [
    ...Object.entries(stack),
    ...(answers.apiCheck === true ? [['api-check', 'true']] : []),
    ...(answers.drafts === false ? [['drafts', 'false']] : []),
    ...(answers.js === false ? [['js', 'false']] : []),
    ...(answers.typecheck === false ? [['typecheck', 'false']] : []),
    ...(answers.jsTests === false ? [['js-tests', 'false']] : []),
    ...(answers.databases && !sqliteOnly(answers.databases)
      ? [['database', `'[${answers.databases.map((value) => JSON.stringify(value)).join(', ')}]'`]]
      : []),
    ...(answered ? layerInputs(answers) : []),
    ...(answers.release === true ? [['release', 'true']] : []),
    ...(language && language !== DEFAULT_LANGUAGE ? [['language', language]] : []),
    ...kept,
    ...Object.entries(toolInputs(answers, current)),
  ];
  const after = withoutJob(withoutJob(afterInputs(existing), V2_CLAUDE_JOB), V2_RELEASE_JOB);
  // The events of the layers: as answered, else as the file turns them on
  const layers = answered ? answers : packageAnswers(current);
  return withInputs(await packageTemplate(branch, layers), inputs, after, inputLeadComments(existing));
}
