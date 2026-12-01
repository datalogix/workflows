import { chmod, writeFile } from 'node:fs/promises';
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

/**
 * Runs database-hint.sh in a folder with `files` (contents by name) and the database input `database`, with extra
 * `env` and a `setup` run after the files are written.
 */
function databaseHint(files, database, { env = {}, setup } = {}) {
  return runScript('setup-laravel/database-hint.sh', {
    env: { ...(database === undefined ? {} : { DATABASE: database }), ...env },
    async setup(dir) {
      for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
      await setup?.(dir);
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

  test.each([
    ['pgsql', 'postgres', 'PostgreSQL'],
    ['mysql', 'mysql', 'MySQL'],
    ['mariadb', 'mariadb', 'MariaDB'],
  ])('reads <server name="DB_CONNECTION"> set to %s', async (connection, database, name) => {
    const result = await databaseHint({
      'phpunit.xml': phpunit(`<server name="DB_CONNECTION" value="${connection}"/>`),
    });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(
      `::warning file=phpunit.xml::phpunit.xml sets DB_CONNECTION=${connection}, but the app is prepared on SQLite and no database server runs. Set the database input (database: ${database}) to run the tests on ${name}.`,
    );
  });

  test('prefers <server> to <env>, as Laravel does', async () => {
    const result = await databaseHint({
      'phpunit.xml': phpunit(
        '<env name="DB_CONNECTION" value="sqlite"/>\n        <server name="DB_CONNECTION" value="mysql"/>',
      ),
    });

    expect(result.stdout).toContain('sets DB_CONNECTION=mysql');
  });

  test.each([
    ['pgsql://app:secret@127.0.0.1/app_test', 'pgsql', 'postgres'],
    ['postgres://app:secret@127.0.0.1/app_test', 'postgres', 'postgres'],
    ['postgresql://app:secret@127.0.0.1/app_test', 'postgresql', 'postgres'],
    ['mysql://root:secret@127.0.0.1/app_test', 'mysql', 'mysql'],
    ['MariaDB://root:secret@127.0.0.1/app_test', 'mariadb', 'mariadb'],
  ])('reads the scheme of DB_URL %s, without printing it', async (url, scheme, database) => {
    const result = await databaseHint({ 'phpunit.xml': phpunit(`<env name="DB_URL" value="${url}"/>`) });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`phpunit.xml sets DB_URL with the ${scheme} scheme`);
    expect(result.stdout).toContain(`(database: ${database})`);
    expect(result.stdout).not.toContain('secret');
  });

  test('reads DB_URL from a <server> tag', async () => {
    const result = await databaseHint({
      'phpunit.xml': phpunit('<server name="DB_URL" value="pgsql://app:app@127.0.0.1/app_test"/>'),
    });

    expect(result.stdout).toContain('(database: postgres)');
  });

  test('prefers DB_URL to DB_CONNECTION, as Laravel does', async () => {
    const sqliteUrl = await databaseHint({
      'phpunit.xml': phpunit(
        '<env name="DB_CONNECTION" value="pgsql"/>\n        <env name="DB_URL" value="sqlite:///:memory:"/>',
      ),
    });
    const serverUrl = await databaseHint({
      'phpunit.xml': phpunit(
        '<env name="DB_CONNECTION" value="sqlite"/>\n        <env name="DB_URL" value="mysql://root:root@127.0.0.1/app"/>',
      ),
    });
    const emptyUrl = await databaseHint({
      'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="pgsql"/>\n        <env name="DB_URL" value=""/>'),
    });

    expect(sqliteUrl.stdout).toBe('');
    expect(serverUrl.stdout).toContain('(database: mysql)');
    expect(emptyUrl.stdout).toContain('sets DB_CONNECTION=pgsql');
  });

  test('warns without failing when phpunit.xml cannot be read', async () => {
    const result = await databaseHint(
      { 'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="pgsql"/>') },
      undefined,
      {
        async setup(dir) {
          await chmod(join(dir, 'phpunit.xml'), 0o000);
        },
      },
    );

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(
      '::warning file=phpunit.xml::Could not read phpunit.xml to check the database of the tests.',
    );
  });

  test('does not warn with database-hint false', async () => {
    const result = await databaseHint(
      { 'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="pgsql"/>') },
      undefined,
      { env: { DATABASE_HINT: 'false' } },
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  test('warns with database-hint true', async () => {
    const result = await databaseHint(
      { 'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="pgsql"/>') },
      undefined,
      { env: { DATABASE_HINT: 'true' } },
    );

    expect(result.stdout).toContain('(database: postgres)');
  });

  test('prefers phpunit.xml to phpunit.xml.dist, as PHPUnit does', async () => {
    const result = await databaseHint({
      'phpunit.xml': phpunit('<env name="DB_CONNECTION" value="sqlite"/>'),
      'phpunit.xml.dist': phpunit('<env name="DB_CONNECTION" value="pgsql"/>'),
    });

    expect(result.stdout).toBe('');
  });
});
