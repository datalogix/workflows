import {
  afterInputs,
  callsOlderMajor,
  flagOf,
  listOf,
  parseInputs,
  scalar,
  stackOf,
  templateBase,
  inputLeadComments,
  withInputs,
} from '../../lib/workflow-file.js';
import { DEFAULT_LANGUAGE, V2_LANGUAGE } from '../../lib/claude.js';
import { offByDefault } from '../../lib/state.js';
import { TOOL_INPUTS, toolAnswers, toolInputs } from '../../lib/tools.js';

export { DEFAULT_LANGUAGE };

export const PROJECT_REF = 'datalogix/workflows/.github/workflows/project.yml@v3';
// Default of the monitoring input of project.yml
const DEFAULT_MONITORING = 'nightwatch';

/** Inputs the setup command manages; any other input in an existing file is kept as it is. */
const MANAGED = [
  'stack',
  'claude',
  'review',
  'security-review',
  'risk-gate',
  'fix-ci',
  'fix-security',
  'deploy',
  'staging',
  'production',
  'production-branch',
  'approvals-medium',
  'approvals-high',
  'count-author',
  'github-deployments',
  'monitoring',
  'incidents',
  'incident-environments',
  'incident-types',
  'language',
  'js',
  'typecheck',
  'js-tests',
  'e2e',
  'database',
  'database-version',
  ...TOOL_INPUTS,
];

// The Claude workflows a project turns off and the risk gate it turns on, by answer and input (the layers question)
export const LAYERS = {
  claude: 'claude',
  review: 'review',
  securityReview: 'security-review',
  riskGate: 'risk-gate',
  fixCi: 'fix-ci',
  fixSecurity: 'fix-security',
};
// The defaults of v2 that v3 changed: setup writes them when it moves a file to v3, so moving changes nothing
const V2_DEFAULTS = { 'risk-gate': 'true', 'fix-security': 'false', language: V2_LANGUAGE };
// Defaults of the approvals inputs of project.yml
const APPROVALS = { approvalsMedium: ['approvals-medium', '1'], approvalsHigh: ['approvals-high', '1'] };

/**
 * The inputs of a project's workflow file, with the defaults of v2 that v3 changed written out (V2_DEFAULTS), so
 * moving it to v3 changes nothing.
 */
export const projectInputs = (inputs, workflow = '') => ({
  ...(callsOlderMajor(workflow, PROJECT_REF) ? V2_DEFAULTS : {}),
  ...inputs,
});

/** Answers implied by a project's workflow file, used as defaults when setup runs again. */
export function projectAnswers(fileInputs, workflow = '') {
  const inputs = projectInputs(fileInputs, workflow);
  const environments = listOf(inputs['incident-environments']);
  const types = listOf(inputs['incident-types']);
  return {
    stack: stackOf(inputs),
    deploy: scalar(inputs.deploy) ?? 'none',
    staging: flagOf(inputs.staging),
    production: scalar(inputs.production) || 'auto',
    productionBranch: scalar(inputs['production-branch']) || null,
    solo: scalar(inputs['count-author'])?.toLowerCase() === 'true',
    githubDeployments: flagOf(inputs['github-deployments']),
    monitoring: scalar(inputs.monitoring)?.toLowerCase() || DEFAULT_MONITORING,
    incidents: flagOf(inputs.incidents),
    incidentStaging: environments ? environments.includes('staging') : undefined,
    incidentPerformance: types ? types.includes('performance') : undefined,
    tests: flagOf(inputs.tests),
    ...Object.fromEntries(Object.entries(LAYERS).map(([answer, input]) => [answer, flagOf(inputs[input])])),
    approvalsMedium: scalar(inputs['approvals-medium']) || null,
    approvalsHigh: scalar(inputs['approvals-high']) || null,
    js: flagOf(inputs.js),
    typecheck: flagOf(inputs.typecheck),
    jsTests: flagOf(inputs['js-tests']),
    e2e: flagOf(inputs.e2e),
    database: scalar(inputs.database)?.toLowerCase() || 'none',
    language: scalar(inputs.language) || DEFAULT_LANGUAGE,
    extraInstructions: scalar(inputs['extra-instructions']),
    updateStacked: scalar(inputs['update-stacked'])?.toLowerCase() === 'true',
    keepFindings: flagOf(inputs['security-keep-findings']),
    // As written: the scripts compare them exactly, so check can tell a value they reject
    securityApprovalOn: scalar(inputs['security-approval-on']) || 'none',
    fixSecurityOn: scalar(inputs['fix-security-on']) || 'high',
    ...toolAnswers(inputs),
  };
}

/** The example project workflow (examples/project.yml) up to its inputs, as setup writes it for the existing file. */
export function projectTemplate(existing, branch) {
  return templateBase(branch, scalar(parseInputs(existing)['production-branch']) || null, 'project.yml');
}

/** The workflow file for the given answers, keeping unmanaged inputs of the existing file. */
export async function renderProjectWorkflow(answers, existing = '', branch = 'main') {
  const managed = {};
  const current = projectInputs(parseInputs(existing), existing);
  // An input whose question was skipped (its answer is undefined) keeps its current value
  const keep = (input) => {
    if (current[input] !== undefined) managed[input] = current[input];
  };
  // laravel is the default of project.yml: only another stack is written, first
  if (answers.stack === undefined) keep('stack');
  else if (answers.stack !== 'laravel') managed.stack = answers.stack;
  // Only a layer off its default is written: false for most, true for the risk gate (offByDefault)
  for (const [answer, input] of Object.entries(LAYERS)) {
    if (answers[answer] === undefined) keep(input);
    else if (answers[answer] === offByDefault(answer)) managed[input] = String(answers[answer]);
  }
  if (answers.deploy && answers.deploy !== 'none') {
    managed.deploy = answers.deploy;
    if (answers.staging === false) managed.staging = 'false';
    else if (answers.productionBranch) managed['production-branch'] = answers.productionBranch;
    if (answers.production === undefined) keep('production');
    else if (answers.production !== 'auto') managed.production = answers.production;
    if (answers.githubDeployments === false) managed['github-deployments'] = 'false';
  }
  for (const [answer, [input, defaultValue]] of Object.entries(APPROVALS)) {
    if (answers[answer] === undefined) keep(input);
    else if (String(answers[answer]).trim() !== defaultValue) managed[input] = String(answers[answer]).trim();
  }
  if (answers.solo) managed['count-author'] = 'true';
  if (answers.monitoring === undefined) keep('monitoring');
  else if (answers.monitoring !== DEFAULT_MONITORING) managed.monitoring = answers.monitoring;
  if (answers.incidents === false) managed.incidents = 'false';
  // The lists keep values setup does not ask about (another environment, a list set when there was no staging)
  const list = (input, defaults, value, answer) => {
    if (answer === undefined) {
      if (current[input] !== undefined) managed[input] = current[input];
      return;
    }
    const existingList = listOf(current[input]) ?? defaults;
    const values = answer ? [...new Set([...existingList, value])] : existingList.filter((item) => item !== value);
    const sameAsDefaults = values.length === defaults.length && defaults.every((item) => values.includes(item));
    if (!sameAsDefaults) managed[input] = `'${JSON.stringify(values)}'`;
  };
  list('incident-environments', ['production', 'staging'], 'staging', answers.incidentStaging);
  list('incident-types', ['exception', 'performance'], 'performance', answers.incidentPerformance);
  if (answers.language === undefined) {
    if (current.language !== undefined) managed.language = current.language;
  } else if (answers.language.trim() !== DEFAULT_LANGUAGE) {
    managed.language = answers.language.trim();
  }
  if (answers.js === undefined) keep('js');
  else if (answers.js === false) managed.js = 'false';
  if (answers.typecheck === undefined) keep('typecheck');
  else if (answers.typecheck === false) managed.typecheck = 'false';
  if (answers.jsTests === undefined) keep('js-tests');
  else if (answers.jsTests === false) managed['js-tests'] = 'false';
  if (answers.e2e === undefined) keep('e2e');
  else if (answers.e2e === false) managed.e2e = 'false';
  // none and sqlite are the default (SQLite for Laravel), so they are not written
  if (answers.database === undefined) keep('database');
  else if (!['none', 'sqlite'].includes(answers.database)) managed.database = answers.database;
  // Not asked: a tag of one engine's image, so it stays only while the engine does
  const engine = (value) => (['none', 'sqlite'].includes(value) ? 'none' : value);
  if (answers.database === undefined || engine(answers.database) === engine(projectAnswers(current).database)) {
    keep('database-version');
  }
  Object.assign(managed, toolInputs(answers, current));

  const kept = Object.entries(current).filter(([key]) => !MANAGED.includes(key));
  const base = await templateBase(branch, managed['production-branch'], 'project.yml');
  return withInputs(base, [...Object.entries(managed), ...kept], afterInputs(existing), inputLeadComments(existing));
}
