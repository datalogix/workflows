import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { expect, test } from 'vitest';
import { PROJECT_REF } from '../../../cli/kinds/project/workflow.js';

const root = join(import.meta.dirname, '../../..');

// Where this repository references itself: workflows, actions, examples, docs, plugins and the CLI (not its tests,
// which also use older majors on purpose)
const DIRS = ['.github', 'examples', 'docs', 'plugins', 'cli'];
const SKIP = new Set(['node_modules', join('cli', 'test')]);
const EXTENSIONS = new Set(['.yml', '.yaml', '.js', '.md', '.json', '.sh']);

async function files(dir) {
  const found = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (SKIP.has(entry.name) || SKIP.has(path)) continue;
    if (entry.isDirectory()) found.push(...(await files(path)));
    else if (EXTENSIONS.has(extname(entry.name))) found.push(path);
  }
  return found;
}

// `datalogix/workflows/.github/workflows/project.yml@v2`, `datalogix/workflows/.github/actions/plugins@v2` and
// `github:datalogix/workflows#v2`
const REFERENCE = /datalogix\/workflows(?:\/[^\s"'`)@#]*)?[@#](v\d+)\b/g;

// A new major moves every internal reference together (docs/maintaining.md): one left behind would make a project
// run a nested workflow, action or CLI of the old major
test('every internal reference uses the major of the CLI', async () => {
  const major = PROJECT_REF.split('@')[1];
  const others = [];
  for (const file of [...(await Promise.all(DIRS.map(files))).flat(), 'README.md']) {
    (await readFile(join(root, file), 'utf8')).split('\n').forEach((line, index) => {
      for (const [reference, version] of line.matchAll(REFERENCE)) {
        if (version !== major) others.push(`${relative(root, join(root, file))}:${index + 1}: ${reference}`);
      }
    });
  }

  expect(others).toEqual([]);
});
