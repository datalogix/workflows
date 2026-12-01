import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { runScript } from './fakes.js';

const phpunit = (env) => `<?xml version="1.0" encoding="UTF-8"?>
<phpunit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" bootstrap="vendor/autoload.php" colors="true">
    <php>
        <env name="APP_ENV" value="testing"/>
        ${env}
    </php>
</phpunit>
`;

/** Runs database-hint.sh in a folder with `files` (contents by name) and the database input `database`. */
function databaseHint(files, database) {
  return runScript('setup-laravel/database-hint.sh', {
    env: database === undefined ? {} : { DATABASE: database },
    async setup(dir) {
      for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
    },
  });
}

describe('setup-laravel database hint', () => {
  test.each([
    ['pgsql', 'postgres', 'PostgreSQL'],
    ['mysql', 'mysql', 'MySQL'],
    ['mariadb', 'mariadb', 'MariaDB'],
  ])('warns when phpunit.xml sets %s and the tests run on SQLite', async (connection, database, name) => {
    const result = await databaseHint({
      'phpunit.xml': phpunit(`<env name="DB_CONNECTION" value="${connection}"/>`),
    });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(
      `::warning file=phpunit.xml::phpunit.xml sets DB_CONNECTION=${connection}, but the app is prepared on SQLite and no database server runs. Set the database input (database: ${database}) to run the tests on ${name}.`,
    );
  });

  test('warns with the sqlite database input', async () => {
    const result = await databaseHint(
      { 'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="pgsql"/>') },
      'sqlite',
    );

    expect(result.stdout).toContain('(database: postgres)');
  });

  test.each(['postgres', 'mysql', 'mariadb'])('does not warn with the database input %s', async (database) => {
    const result = await databaseHint(
      { 'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="pgsql"/>') },
      database,
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  test.each([
    ['sqlite', '<env name="DB_CONNECTION" value="sqlite"/>\n        <env name="DB_DATABASE" value=":memory:"/>'],
    ['no DB_CONNECTION', ''],
    ['a commented-out DB_CONNECTION', '<!-- <env name="DB_CONNECTION" value="pgsql"/> -->'],
    ['another variable', '<env name="REDIS_CONNECTION" value="mysql"/>'],
  ])('does not warn for %s', async (_, env) => {
    const result = await databaseHint({ 'phpunit.xml': phpunit(env) });

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  test('does not warn without phpunit.xml', async () => {
    const result = await databaseHint({});

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  test('reads phpunit.xml.dist without phpunit.xml, whatever the order of the attributes', async () => {
    const result = await databaseHint({
      'phpunit.xml.dist': phpunit(`<env value='mysql' force="true" name='DB_CONNECTION' />`),
    });

    expect(result.stdout).toContain('::warning file=phpunit.xml.dist::phpunit.xml.dist sets DB_CONNECTION=mysql');
  });

  test('prefers phpunit.xml to phpunit.xml.dist, as PHPUnit does', async () => {
    const result = await databaseHint({
      'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="sqlite"/>'),
      'phpunit.xml.dist': phpunit('<env name="DB_CONNECTION" value="pgsql"/>'),
    });

    expect(result.stdout).toBe('');
  });
});
