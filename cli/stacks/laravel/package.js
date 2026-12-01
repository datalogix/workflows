import { packageKind } from '../../kinds/package/index.js';
import { PACKAGE_DATABASES } from '../../kinds/package/workflow.js';
import { NO_TESTS } from '../../lib/tools.js';
import { clack, orExit, question } from '../../lib/ui.js';
import { DATABASES, databaseOf, jsStep, jsTestsStep, nodeScripts, typecheckStep } from './app.js';
import { inspectTools, NO_TOOLS, toolSteps } from './tools.js';

// What a Laravel package adds to package.yml (cli/kinds/package/index.js): its lint and test tools, the databases of
// its tests and package.json scripts

const VALUES = PACKAGE_DATABASES;
// --database sqlite,mysql,postgres: none is SQLite, as for an app
const databaseList = (value) => [...new Set(value.split(',').map(databaseOf).filter(Boolean))];

/** The databases the tests run on, one run of the matrix each (laravel-package-tests' database input). */
export const databasesStep = {
  id: 'databases',
  flag: 'database',
  validate: (value) => {
    const list = databaseList(value ?? '');
    return list.length && list.every((database) => VALUES.includes(database))
      ? undefined
      : `use ${VALUES.join(', ')} separated by commas`;
  },
  parse: databaseList,
  // Not when the tests are off; a value setup cannot read is kept (setup warns) unless --database replaces it
  when: (a, ctx) =>
    ctx.state.current?.tests !== false &&
    (a.testRun ?? ctx.state.current?.testCommand) !== NO_TESTS &&
    (ctx.state.current?.databases !== null || ctx.flags?.database !== undefined),
  ask: async ({ header, ctx }) => {
    const current = (ctx.state.current?.databases ?? []).filter((database) => VALUES.includes(database));
    const chosen = orExit(
      await clack.multiselect({
        message: question(
          header,
          'Databases for the tests',
          'The tests run once per database; a server is started as a service, its connection in the DB_* variables',
        ),
        options: DATABASES.map(({ value, label, hint }) => ({
          value,
          label,
          hint: value === 'sqlite' ? "the package's own connection" : hint,
        })),
        initialValues: current.length ? current : ['sqlite'],
        required: true,
      }),
    );
    // The file's order, which picks the database of the coverage report (the first), then the new ones
    return [...current.filter((database) => chosen.includes(database)), ...chosen.filter((d) => !current.includes(d))];
  },
};

export default packageKind({
  empty: { tools: NO_TOOLS, nodeScripts: [] },
  /** What collectState reads from the folder for a Laravel package: its lint and test tools and package.json scripts. */
  inspect: async (root) => ({ tools: await inspectTools(root), nodeScripts: await nodeScripts(root) }),
  steps: () => [...toolSteps('package'), databasesStep, jsStep, typecheckStep, jsTestsStep],
});
