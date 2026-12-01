import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { PACKAGE_CHECKS } from '../kinds/package/index.js';
import { PROJECT_CHECKS } from '../kinds/project/index.js';

const root = join(import.meta.dirname, '../..');

/** The jobs of a workflow file, as { id, name, uses }: the top-level keys under `jobs:` and their own name and uses. */
async function jobs(file) {
  const found = [];
  let inJobs = false;
  for (const line of (await readFile(join(root, file), 'utf8')).split('\n')) {
    if (/^\S/.test(line)) inJobs = line.startsWith('jobs:');
    if (!inJobs) continue;
    const id = line.match(/^ {2}([\w-]+):\s*$/)?.[1];
    if (id) found.push({ id });
    const [, key, value] = line.match(/^ {4}(name|uses):\s*["']?(.*?)["']?\s*$/) ?? [];
    if (key && found.length) found.at(-1)[key] = value;
  }
  return found;
}

// The workflow of this repository a job calls, at its path here
const LOCAL = /^datalogix\/workflows\/(\.github\/workflows\/[\w.-]+\.yml)@/;

/**
 * Whether the check named by `segments` (`pipeline`, `tests`, `tests`) runs from `file`: GitHub names a check after
 * the name of each job it goes through, or its id without one. Every job that matches must lead to the check, since
 * which one runs depends on the stack (tests and js-tests are both named tests).
 */
async function runs(file, segments) {
  const [first, ...rest] = segments;
  const matching = (await jobs(file)).filter((job) => (job.name ?? job.id) === first);
  if (!matching.length) return false;
  if (!rest.length) return true;
  for (const job of matching) {
    const local = job.uses?.match(LOCAL)?.[1];
    if (!local || !(await runs(local, rest))) return false;
  }
  return true;
}

// The workflow files setup writes come from the examples, so a required check must run from them: renaming a job on
// its way breaks the rulesets of protected projects
test.each(Object.entries(PROJECT_CHECKS))('the project check %s runs from examples/project.yml', async (_, check) => {
  expect(await runs('examples/project.yml', check.split(' / '))).toBe(true);
});

test.each(Object.entries(PACKAGE_CHECKS))('the package check %s runs from a package example', async (_, check) => {
  const examples = ['examples/package.yml', 'examples/package-claude.yml', 'examples/package-release.yml'];
  const results = await Promise.all(examples.map((file) => runs(file, check.split(' / '))));
  expect(results).toContain(true);
});
