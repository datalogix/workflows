import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CLAUDE_INSTALL, SETUP } from './evaluate.js';
import { bold, clack, cyan, dim, orExit, question } from './ui.js';

// What the Claude workflows need from any project or package that turns them on: the Claude token, the Claude GitHub
// App, the team language and the labels that start them (cli/kinds/project for apps, cli/kinds/package for packages)

// Default of the language input of project.yml and package.yml, and what setup suggests when the repository says none
export const DEFAULT_LANGUAGE = 'en';
// What a v2 workflow file without a language input wrote in: setup writes it when it moves the file to v3
export const V2_LANGUAGE = 'pt-BR';

// A line of CLAUDE.md that names the language of the issues, pull requests or commits, e.g. "- Issues and pull
// requests: English"
const LANGUAGE_RULE =
  /^\s*[-*]?\s*(?:issues|pull requests|prs?|commits?)\b[^:\n]*:\s*(?:\S+\s+){0,3}?(english|ingl[êe]s|portuguese|portugu[êe]s|pt-br)\b/imu;
// Common words of each language: the text is in the one with clearly more of them
const WORDS = {
  'pt-BR': ['que', 'não', 'para', 'com', 'uma', 'os', 'das', 'dos', 'são', 'também', 'está', 'como', 'mais', 'pelo'],
  en: ['the', 'and', 'with', 'for', 'is', 'are', 'this', 'that', 'to', 'of', 'it', 'you', 'from', 'by'],
};

/** The language a text is written in, pt-BR or en, or null when it has too few common words or no clear winner. */
export function textLanguage(text) {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const count = (language) => words.filter((word) => WORDS[language].includes(word)).length;
  const pt = count('pt-BR');
  const en = count('en');
  if (pt + en < 20) return null;
  if (pt >= en * 2) return 'pt-BR';
  if (en >= pt * 2) return 'en';
  return null;
}

/**
 * The language the repository asks for, which setup suggests: the language CLAUDE.md names for the issues, pull
 * requests or commits, else the one its README is written in (written for people), else the one of CLAUDE.md; null
 * when none says.
 */
export async function repositoryLanguage(root) {
  const read = (path) => readFile(join(root, path), 'utf8').catch(() => '');
  const claude = `${await read('CLAUDE.md')}\n${await read('.claude/CLAUDE.md')}`;
  const rule = LANGUAGE_RULE.exec(claude)?.[1].toLowerCase();
  if (rule) return /^(english|ingl)/.test(rule) ? 'en' : 'pt-BR';
  return textLanguage(await read('README.md')) ?? textLanguage(claude);
}

// The labels of the Claude workflows, shown in the target projects' GitHub in the project's language (labelDescription)
export const CLAUDE_LABEL = {
  name: 'claude',
  color: '1d76db',
  description: {
    pt: 'Claude implementa e abre um pull request',
    en: 'Claude implements it and opens a pull request',
  },
};
export const PLAN_LABEL = {
  name: 'claude-plan',
  color: '0e8a16',
  description: { pt: 'Claude publica um plano de implementação', en: 'Claude posts an implementation plan' },
};
export const NO_REVIEW_LABEL = {
  name: 'no-review',
  color: 'ededed',
  description: { pt: 'Pula a revisão do Claude', en: "Skips Claude's review" },
};

// What the reads below return, before they are read
export const CLAUDE_STATE = {
  labels: [],
  labelDescriptions: {},
  claudeToken: { repository: false, organization: false },
  // How the Claude GitHub App reaches the owner's repositories (github.claudeApp); 'all' until it is read
  claudeApp: 'all',
};

const notEmpty = (value) => (value?.trim() ? undefined : 'Required');
const ownerOf = (repository) => repository.split('/')[0];

// Goes into Claude's system prompt between double quotes: letters, digits, spaces, hyphens and underscores only
export const validLanguage = (value) =>
  /^\p{L}[\p{L}\p{N} _-]*$/u.test(value?.trim() ?? '') ? undefined : 'Use a language name or code, e.g. pt-BR or en';

/** A fixed text ({ en, pt }) in the project's language: Portuguese for pt-*, English otherwise, as in the workflows. */
export function textIn(texts, language) {
  return /^pt/i.test(language?.trim() ?? '') ? texts.pt : texts.en;
}

/** A label's description in the project's language. */
export function labelDescription(label, language) {
  return textIn(label.description, language);
}

/** The labels of the repository and their descriptions. */
export async function readLabels(github, read) {
  const labels = await read('labels', github.labels());
  return {
    labels: labels.map((label) => label.name),
    // By label name, as GitHub spells it
    labelDescriptions: Object.fromEntries(labels.map((label) => [label.name, label.description ?? ''])),
  };
}

/** Whether the repository can read a Claude token, and how the Claude GitHub App reaches the owner's repositories. */
export async function readClaude(github, read) {
  const [repository, organization, claudeApp] = await Promise.all([
    read('secrets', github.hasRepositorySecret('CLAUDE_CODE_OAUTH_TOKEN')),
    // Optional: without access to organization secrets, setup asks for the token
    github.hasOrganizationSecret('CLAUDE_CODE_OAUTH_TOKEN').catch(() => false),
    // Optional: null when gh cannot see the organization's GitHub Apps, or the read fails (check and nextSteps say so)
    github.claudeApp().catch(() => null),
  ]);
  return { claudeToken: { repository, organization }, claudeApp };
}

/** The Claude token, asked when the repository cannot read one (and when(answers) says the workflows need it). */
export function claudeTokenStep({ when = () => true, about } = {}) {
  return {
    id: 'claudeToken',
    when: (a, ctx) => when(a, ctx) && !ctx.state.claudeToken.repository && !ctx.state.claudeToken.organization,
    ask: async ({ header }) =>
      orExit(
        await clack.password({
          message: question(
            header,
            `Claude token${dim('  from `claude setup-token`; stored as a repository secret')}`,
            about ??
              'Used by every Claude workflow: @claude, the reviews, Fix CI and the analysis of production problems',
          ),
          validate: notEmpty,
        }),
      ),
  };
}

/** The language of what is written for the team (the language input). */
export function languageStep({ when } = {}) {
  return {
    id: 'language',
    flag: 'language',
    ...(when ? { when } : {}),
    validate: validLanguage,
    ask: async ({ header, ctx }) =>
      orExit(
        await clack.text({
          message: question(
            header,
            `Language of what is written for the team${dim('  issues, pull requests, comments and commits')}`,
          ),
          // The workflow file's, else the one the repository asks for (repositoryLanguage)
          initialValue: ctx.state.current?.language ?? ctx.state.repositoryLanguage ?? DEFAULT_LANGUAGE,
          placeholder: DEFAULT_LANGUAGE,
          validate: validLanguage,
        }),
      ),
  };
}

/** Creates the missing labels, and translates the descriptions still in another language's default text. */
export function labelsTask(labels, { github, state, language }) {
  return {
    title: 'Labels',
    run: async () => {
      // Label names are case-insensitive on GitHub: "Rollback" is the rollback label
      const existing = new Map(state.labels.map((name) => [name.toLowerCase(), name]));
      const missing = labels.filter((label) => !existing.has(label.name.toLowerCase()));
      // A description that is still the default text in another language follows the project's language; one written
      // by hand is kept
      const translations = labels
        .map((label) => ({ name: existing.get(label.name.toLowerCase()), label }))
        .filter(({ name, label }) => {
          const current = state.labelDescriptions[name];
          return (
            name && current !== labelDescription(label, language) && Object.values(label.description).includes(current)
          );
        });
      // Each label is its own request, independent of the others
      await Promise.all([
        ...missing.map((label) => github.createLabel(label.name, label.color, labelDescription(label, language))),
        ...translations.map(({ name, label }) => github.setLabelDescription(name, labelDescription(label, language))),
      ]);
      const translated = translations.map(({ name }) => name);
      const changes = [
        ...(missing.length ? [`created ${missing.map((label) => label.name).join(', ')}`] : []),
        ...(translated.length ? [`translated ${translated.join(', ')}`] : []),
      ];
      return changes.length ? changes.join(', ') : 'unchanged';
    },
  };
}

/** Stores the Claude token typed in setup, when one was. */
export function claudeTokenTasks(answers, github) {
  if (!answers.claudeToken) return [];
  return [
    {
      title: 'Claude token',
      run: async () => {
        await github.setSecret('CLAUDE_CODE_OAUTH_TOKEN', answers.claudeToken);
        return 'stored as a repository secret';
      },
    },
  ];
}

/** The check items of the labels: an error for a missing one, a warning for a missing optional one. */
export function labelItems({ ok, warn, error }, state, labels) {
  // Label names are case-insensitive on GitHub
  const names = new Set(state.labels.map((name) => name.toLowerCase()));
  const missingLabels = labels.filter((label) => !names.has(label.name.toLowerCase()));
  const labelNames = (list) => list.map((label) => label.name).join(', ');
  const needed = missingLabels.filter((label) => !label.optional);
  const optional = missingLabels.filter((label) => label.optional);
  if (needed.length) error(`Missing labels: ${labelNames(needed)}`, SETUP);
  for (const label of optional) warn(`Missing label: ${label.name} (${label.optional})`, SETUP);
  if (!missingLabels.length) ok('Labels');
}

/** The check items of the Claude token and the Claude GitHub App. */
export function claudeItems({ ok, warn, error }, state) {
  if (state.claudeToken.repository) ok('CLAUDE_CODE_OAUTH_TOKEN (repository secret)');
  else if (state.claudeToken.organization) ok('CLAUDE_CODE_OAUTH_TOKEN (organization secret)');
  else error('CLAUDE_CODE_OAUTH_TOKEN is not available to this repository', SETUP);

  if (state.claudeApp === 'all') ok('Claude GitHub App (every repository)');
  else if (state.claudeApp === 'selected')
    warn(
      'The Claude GitHub App reaches only selected repositories: without this one, the Claude workflows cannot act',
      'add it in Settings > GitHub Apps > Claude > Configure',
    );
  else if (state.claudeApp === 'none') error('The Claude GitHub App is not installed', CLAUDE_INSTALL);
  else
    warn(
      'Could not see whether the Claude GitHub App reaches this repository',
      'run check as an organization admin after gh auth refresh -s admin:org',
    );
}

/** What it takes for the Claude GitHub App to reach the repository. */
export function claudeAppNextSteps(answers, state) {
  const owner = ownerOf(answers.repository);
  const claudeInstall = cyan(CLAUDE_INSTALL);
  if (state.claudeApp === 'none') {
    return [
      `Install the Claude GitHub App on ${bold(owner)}, or the Claude workflows (mentions, reviews, fix-ci, incidents) cannot act:\n  ${claudeInstall}`,
    ];
  } else if (state.claudeApp === 'selected') {
    return [
      `The Claude GitHub App reaches only selected repositories of ${bold(owner)}: add ${bold(answers.repository)} in its settings (${bold('Settings > GitHub Apps > Claude > Configure')}), or the Claude workflows cannot act on it.`,
    ];
  } else if (state.claudeApp === null) {
    return [
      `Could not see the GitHub Apps of ${bold(owner)} (it takes an organization admin and ${cyan('gh auth refresh -s admin:org')}): make sure the Claude GitHub App reaches ${bold(answers.repository)}:\n  ${claudeInstall}`,
    ];
  }
  return [];
}

/**
 * The inputs that go into Claude's system prompt between double quotes (claude_args): a double quote in
 * extra-instructions or language cuts the arguments, so every Claude job fails; a language that is not a plain name
 * or code (what setup accepts) is only warned about. A language set by an expression (${{ vars.X }}) is not known here.
 */
export function promptInputItems({ warn, error }, a) {
  for (const [input, value] of [
    ['extra-instructions', a?.extraInstructions],
    ['language', a?.language],
  ]) {
    if (value?.includes('"'))
      error(
        `${input} has a double quote, which cuts the arguments of every Claude job`,
        input === 'language'
          ? 'use a language name or code, e.g. pt-BR or en'
          : 'use single quotes, or move it to CLAUDE.md',
      );
  }
  const language = a?.language;
  if (language && !language.includes('"') && !language.includes('${{') && validLanguage(language))
    warn(`language is ${language}, not a language name or code`, 'use one, e.g. pt-BR or en');
}

/**
 * Warnings for the security inputs that have no effect as set: fix-security and security-approval-on read the open
 * findings the security review comment keeps, so they need the security review with keep-findings (fix-security also
 * runs only with claude; security-approval-on needs the risk gate). `on` gives whether each layer runs.
 */
export function securityInputItems({ warn, error }, a, on) {
  // The risk gate and the fix-security job fail on any other value: the gate is a required check
  const values = [
    ['security-approval-on', a?.securityApprovalOn, ['none', 'high', 'medium', 'low']],
    ['fix-security-on', a?.fixSecurityOn, ['high', 'medium', 'low']],
  ];
  for (const [input, value, accepted] of values) {
    if (value !== undefined && !accepted.includes(value))
      error(
        `${input} is ${value}, which the workflows reject, so ${input === 'fix-security-on' ? 'the fix-security job fails' : 'the risk gate fails every pull request'}`,
        `use ${accepted.join(', ')} (lowercase)`,
      );
  }
  const keeps = a?.keepFindings !== false;
  // Without claude, nothing of Claude's runs: fix-security on (its default) is no surprise then
  if (a?.fixSecurity !== false && on.claude) {
    const missing = [
      ...(on.securityReview ? [] : ['the security review']),
      ...(keeps ? [] : ['security-keep-findings']),
    ];
    if (missing.length)
      warn(
        `fix-security is on, but without ${missing.join(' and ')} Claude never fixes a finding`,
        `${SETUP}, or turn fix-security off`,
      );
  }
  if (a?.securityApprovalOn && a.securityApprovalOn !== 'none' && values[0][2].includes(a.securityApprovalOn)) {
    const missing = [
      ...(on.securityReview ? [] : ['the security review']),
      ...(on.riskGate ? [] : ['the risk gate']),
      ...(keeps ? [] : ['security-keep-findings']),
    ];
    if (missing.length)
      warn(
        `security-approval-on is ${a.securityApprovalOn}, but without ${missing.join(' and ')} no approval is ever required for an open finding`,
        `${SETUP}, or set security-approval-on: none`,
      );
  }
}

/** update-stacked merges with the release GitHub App's token, so the pull requests above run their checks. */
export function stackedItems({ ok, error }, state) {
  if (!state.current?.updateStacked) return;
  if (state.releaseApp) ok('Stacked pull requests updated by the release GitHub App');
  else
    error(
      'update-stacked is on, but RELEASE_APP_CLIENT_ID and RELEASE_APP_PRIVATE_KEY are missing, so stacked pull requests are not updated',
      'see docs/organization-setup.md in datalogix/workflows',
    );
}
