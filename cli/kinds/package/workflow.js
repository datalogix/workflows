import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_LANGUAGE } from '../../lib/claude.js';
import { packageRoot } from '../../lib/project.js';
import { TOOL_INPUTS, toolAnswers, toolInputs } from '../../lib/tools.js';
import {
  afterInputs,
  flagOf,
  hasJob,
  jobText,
  lf,
  parseInputs,
  listOf,
  scalar,
  stackOf,
  templateBase,
  upToPipeline,
  withInputs,
  withoutEvents,
  withoutJob,
} from '../../lib/workflow-file.js';

// The workflow file of a package calls package.yml, at the same path as a project's
export const PACKAGE_REF = 'datalogix/workflows/.github/workflows/package.yml@v2';

// The job of the package's workflow file that calls package-claude.yml: the Claude layers and the risk gate, with the
// permissions they need, apart from the tests (package.yml), which keep contents: read
export const CLAUDE_JOB = 'claude';

// The job of the package's workflow file that calls package-release.yml: the release pull request, the tag, the GitHub
// release and, for js, npm, on pushes after the tests, with the permissions releases need. Its presence turns them on
export const RELEASE_JOB = 'release';

// The Claude layers and the risk gate a package turns on, by answer and input of the claude job (the layers question):
// off by default in package-claude.yml
export const PACKAGE_LAYERS = {
  claude: 'claude',
  review: 'review',
  securityReview: 'security-review',
  riskGate: 'risk-gate',
};
// The layers that run Claude, with its token, App and labels; the risk gate needs none of them
const CLAUDE_LAYERS = ['claude', 'review', 'securityReview'];

// The fix of failed tests on Claude's own pull requests: on by default in package-claude.yml, with claude, so only a
// fix that is off is written (fix-ci: false)
export const FIX_CI = 'fix-ci';
// Claude fixing the security findings of its own pull requests: off in package-claude.yml, so only written when on,
// with claude
export const FIX_SECURITY = 'fix-security';

// The events of examples/package-claude.yml that run each layer, beyond pull_request, which every layer and the tests
// share: the file keeps those of the layers that are on
export const LAYER_EVENTS = {
  claude: ['issues', 'issue_comment', 'pull_request_review_comment', 'pull_request_review'],
  review: [],
  securityReview: [],
  riskGate: ['pull_request_review'],
};

/** The events of examples/package-claude.yml that no layer of the answers needs. */
const unusedEvents = (a) => {
  const used = new Set(
    Object.entries(LAYER_EVENTS).flatMap(([answer, events]) => (a?.[answer] === true ? events : [])),
  );
  return [...new Set(Object.values(LAYER_EVENTS).flat())].filter((event) => !used.has(event));
};

// GitHub's default types of pull_request, and the one a draft marked ready for review sends
const READY_TYPES = '    types: [opened, synchronize, reopened, ready_for_review]';

/** The template with ready_for_review among the types of its pull_request event, when it lists none. */
const withReadyForReview = (template) =>
  template.replace(/^( {2}pull_request:[ \t]*\n)(?! {4}types:)/m, `$1${READY_TYPES}\n`);

/** Whether the answers turn on any Claude layer. */
export const claudeOn = (a) => CLAUDE_LAYERS.some((answer) => a?.[answer] === true);

/** Whether the answers turn on any layer of the claude job: a Claude layer or the risk gate. */
export const layersOn = (a) => Object.keys(PACKAGE_LAYERS).some((answer) => a?.[answer] === true);

/**
 * Answers implied by a package's workflow file: from the pipeline job, its stack, the tests it turns off, the public
 * API check, the package.json scripts (js) and its lint and test tools; from the claude job (claudeInputs), the layers it turns on (off unless the
 * input is true) and the team language.
 */
export function packageAnswers(inputs, claudeInputs = {}) {
  return {
    stack: stackOf(inputs),
    tests: flagOf(inputs.tests),
    coverage: flagOf(inputs.coverage),
    ...Object.fromEntries(
      Object.entries(PACKAGE_LAYERS).map(([answer, input]) => [
        answer,
        scalar(claudeInputs[input])?.toLowerCase() === 'true',
      ]),
    ),
    fixCi: flagOf(claudeInputs[FIX_CI]),
    keepFindings: flagOf(claudeInputs['security-keep-findings']),
    fixSecurity: scalar(claudeInputs['fix-security'])?.toLowerCase() === 'true',
    // As written: the scripts compare them exactly, so check can tell a value they reject
    securityApprovalOn: scalar(claudeInputs['security-approval-on']) || 'none',
    fixSecurityOn: scalar(claudeInputs['fix-security-on']) || 'high',
    updateStacked: scalar(claudeInputs['update-stacked'])?.toLowerCase() === 'true',
    language: scalar(claudeInputs.language) || DEFAULT_LANGUAGE,
    extraInstructions: scalar(claudeInputs['extra-instructions']),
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
 * packageAnswers of a whole workflow file: the inputs of its pipeline job and of its claude job, and whether it has the
 * release job (release). The team language is the claude job's, else the release job's.
 */
export function workflowAnswers(inputs, workflow = '') {
  const claudeInputs = parseInputs(workflow, CLAUDE_JOB);
  const releaseInputs = parseInputs(workflow, RELEASE_JOB);
  const language = scalar(claudeInputs.language) || scalar(releaseInputs.language) || DEFAULT_LANGUAGE;
  return { ...packageAnswers(inputs, claudeInputs), language, release: hasJob(workflow, RELEASE_JOB) };
}

/**
 * The example package workflow up to its inputs: examples/package-claude.yml with a layer on, with only the events of
 * the layers that are on (all of them when `layers` is not given), else package.yml.
 */
export async function packageTemplate(branch, withLayers = false, layers = null) {
  if (!withLayers) return templateBase(branch, null, 'package.yml');
  const base = upToPipeline(await templateBase(branch, null, 'package-claude.yml'));
  return layers ? withoutEvents(base, unusedEvents(layers)) : base;
}

/** A job of an example up to its with: line, which setup writes after. */
async function jobHead(example, name) {
  const template = await readFile(join(packageRoot, 'examples', example), 'utf8');
  const job = jobText(template, name);
  return job.slice(0, job.search(/^ {4}with:/m)).trimEnd();
}

/** The inputs of the claude job that setup writes: the layers that are on, the stack, the language and count-author. */
function claudeJobInputs(answers) {
  const inputs = [['tests-result', '${{ needs.pipeline.result }}']];
  // laravel is the default of package-claude.yml: only another stack is written
  if (answers.stack && answers.stack !== 'laravel') inputs.push(['stack', answers.stack]);
  for (const [answer, input] of Object.entries(PACKAGE_LAYERS)) {
    // Off is package-claude.yml's default: only a layer that is on is written
    if (answers[answer] === true) inputs.push([input, 'true']);
  }
  if (answers.claude === true && answers.fixCi === false) inputs.push([FIX_CI, 'false']);
  if (answers.claude === true && answers.fixSecurity === true) inputs.push([FIX_SECURITY, 'true']);
  if (answers.language?.trim() && answers.language.trim() !== DEFAULT_LANGUAGE)
    inputs.push(['language', answers.language.trim()]);
  // A solo maintainer cannot approve their own pull requests: the risk gate counts them as one approval
  if (answers.riskGate === true && answers.solo === true) inputs.push(['count-author', 'true']);
  return inputs;
}

// The inputs of the claude job setup manages; any other (model, approvals, ...) is kept
const CLAUDE_MANAGED = [
  'tests-result',
  'stack',
  ...Object.values(PACKAGE_LAYERS),
  FIX_CI,
  FIX_SECURITY,
  'language',
  'count-author',
];

/** The claude job of the answers, with the other inputs of the existing claude job. */
async function claudeJob(answers, existing) {
  const kept = Object.entries(parseInputs(existing, CLAUDE_JOB)).filter(([key]) => !CLAUDE_MANAGED.includes(key));
  const inputs = [...claudeJobInputs(answers), ...kept];
  return [
    await jobHead('package-claude.yml', CLAUDE_JOB),
    '    with:',
    ...inputs.map(([key, value]) => `      ${key}: ${value}`),
  ].join('\n');
}

// The inputs of the release job setup manages; any other is kept
const RELEASE_MANAGED = ['stack', 'language'];

/** The release job of examples/package-release.yml with the stack, the language and the other existing inputs. */
async function releaseJob(answers, existing) {
  const current = parseInputs(existing, RELEASE_JOB);
  const kept = Object.entries(current).filter(([key]) => !RELEASE_MANAGED.includes(key));
  // The stack is always written, so the job has a with: block and package-release.yml knows a js package
  const stack = answers.stack ?? scalar(current.stack) ?? 'laravel';
  const inputs = [['stack', stack]];
  const language = answers.language?.trim() ?? scalar(current.language);
  if (language && language !== DEFAULT_LANGUAGE) inputs.push(['language', language]);
  return [
    await jobHead('package-release.yml', RELEASE_JOB),
    '    with:',
    ...[...inputs, ...kept].map(([key, value]) => `      ${key}: ${value}`),
  ].join('\n');
}

/**
 * A package's workflow file with pushes to the default branch, the lint, test, package.json scripts and public API
 * inputs of the answers in the pipeline job and every other input of the existing file. With a layer on (or, when the layers question was not
 * asked, an existing claude job), the file is examples/package-claude.yml: its events, and the claude job with the
 * layers, the language and its other existing inputs. With every layer off, it is examples/package.yml, without the
 * claude job, so the file grants only contents: read as before the layers existed. With release on (or, when the
 * question was not asked, an existing release job), the release job of examples/package-release.yml follows.
 */
export async function renderPackageWorkflow(existing = '', branch = 'main', answers = {}) {
  const current = parseInputs(existing);
  // laravel is the default of package.yml: only another stack is written
  const stack = answers.stack && answers.stack !== 'laravel' ? { stack: answers.stack } : {};
  // Off is package.yml's default: written only when on, managed once the question was answered
  const apiCheck = answers.apiCheck === undefined ? [] : ['api-check'];
  // On is package.yml's default: written only when off, managed once the question was answered
  const drafts = answers.drafts === undefined ? [] : ['drafts'];
  // On is package.yml's default: written only when off, managed once the question was answered
  const js = [
    ...(answers.js === undefined ? [] : ['js']),
    ...(answers.typecheck === undefined ? [] : ['typecheck']),
    ...(answers.jsTests === undefined ? [] : ['js-tests']),
  ];
  // The databases of the tests (Laravel), managed once the question was answered
  const database = answers.databases === undefined ? [] : ['database'];
  const managed = [...(answers.stack ? ['stack'] : []), ...apiCheck, ...drafts, ...js, ...database, ...TOOL_INPUTS];
  const kept = Object.entries(current).filter(([key]) => !managed.includes(key));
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
    ...kept,
    ...Object.entries(toolInputs(answers, current)),
  ];

  // The layers are managed only once the layers question was answered; otherwise the existing claude job stays
  const answered = Object.keys(PACKAGE_LAYERS).some((answer) => answers[answer] !== undefined);
  const withLayers = answered ? layersOn(answers) : hasJob(existing, CLAUDE_JOB);
  const job = !withLayers
    ? ''
    : answered
      ? await claudeJob(answers, existing)
      : (jobText(lf(existing), CLAUDE_JOB) ?? '');
  // Releases: on when answered, else as the existing file has them
  const withRelease = answers.release === undefined ? hasJob(existing, RELEASE_JOB) : answers.release === true;
  const release = !withRelease
    ? ''
    : answers.release === undefined
      ? (jobText(lf(existing), RELEASE_JOB) ?? '')
      : await releaseJob(answers, existing);
  const after = withoutJob(withoutJob(afterInputs(existing), CLAUDE_JOB), RELEASE_JOB);
  // The events of the layers: as answered, else as the existing claude job turns them on
  const layers = answered ? answers : packageAnswers({}, parseInputs(existing, CLAUDE_JOB));
  // Tests that skip drafts run when one is marked ready for review: package.yml's pull_request event lists no types
  const skipsDrafts = (answers.drafts ?? flagOf(current.drafts)) === false;
  const template = await packageTemplate(branch, withLayers, layers);
  return withInputs(
    skipsDrafts ? withReadyForReview(template) : template,
    inputs,
    [job, release, after].filter(Boolean).join('\n\n'),
  );
}
