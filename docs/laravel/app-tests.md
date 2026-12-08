# Laravel app tests

The `tests` job of [`project`](../reference.md#project) calls `laravel-app-tests`, and its check `pipeline / tests / tests` is required by the [branch ruleset](../verification-layers.md#branch-ruleset).

`project` passes `pint`, `phpstan`, `lint-command`, `test-command`, `min-coverage`, `database`, `database-version`, the [audits](#dependency-audits) and `e2e` (as `browser`) to [`laravel-app-tests`](#inputs), but not `timeout-minutes`: the tests job stops after 30 minutes.

## Dependency audits

| Lockfile | Command |
| --- | --- |
| `composer.lock` | `composer audit --locked --abandoned=report` (any advisory fails; abandoned packages are only reported) |
| `package-lock.json` | `npm audit --audit-level=high` |
| `pnpm-lock.yaml` | `pnpm audit --audit-level high` |
| `yarn.lock` | `yarn audit --level high` (Yarn 1) or `yarn npm audit --recursive --severity high` (Yarn 2+) |

The Node audit fails only on high and critical advisories, as npm publishes many low ones, and includes the dev dependencies: in a Laravel app, Vite and the frontend libraries are usually there and end up in the bundle. On pull requests each audit runs only when its lockfile changes, so a new advisory does not block unrelated pull requests; the weekly run catches advisories published later. Without a lockfile, the audit is skipped. An audit that cannot compare the lockfile with the base branch, or a Yarn 1 audit that did not finish (the registry unreachable), fails instead of passing silently.

### Ignoring one advisory

Prefer ignoring a single advisory to turning an audit off, so the rest of it keeps running:

- **Composer**: list it in `config.audit.ignore` of `composer.json`, with the reason (e.g. `"audit": {"ignore": {"CVE-2026-1234": "Only reachable from the admin CLI"}}`); `composer audit` honors it.
- **Node**: `npm audit` cannot ignore a single advisory. Force a fixed version of the dependency with `overrides` (npm, pnpm) or `resolutions` (Yarn) in `package.json`; only when there is no fixed version, set `node-audit: false` until there is one.

`audit: false` turns off every audit; `composer-audit: false` or `node-audit: false` only that one.

## Lint and test suite

Setup reads `composer.json` and asks two questions, starting from what is installed:

- **Lint checks**: Laravel Pint (on pull requests, only the files they change, and in the merge queue those of the queued group; every file on pushes, scheduled and manual runs), PHPStan, Rector (in a dry run, when `rector.php` exists), ESLint, Prettier and Stylelint (those the [JS style check](../lint.md#eslint-prettier-and-stylelint) would run), and another command. The installed tools come checked; unchecking one writes `pint: false`, `phpstan: false`, `rector: false`, `eslint: false`, `prettier: false` or `stylelint: false`, and unchecking everything turns lint off. Another command (`lint-command`) runs after them, on every event; setup suggests the `composer.json` scripts that only check (e.g. `composer lint:check && composer types:check`), leaving out what Pint, PHPStan and Rector already cover.
- **Test suite**: the suggested command, another command (`test-command`) or off (`test-command: none`). The suggestion is `composer test` when that script only runs tests, and `php artisan test` when it also runs Pint or PHPStan (as in the Laravel starter kits), so lint does not run twice, nor Pint on every file. Without Pest, PHPUnit or a `test` script, the question starts at off.

Laravel apps also compile their Blade views and check the compiled PHP with `php -l` (`views: false` turns it off), which catches a view that compiles to invalid PHP before a page renders it.

Each check runs even when an earlier one failed (a Pint failure still runs PHPStan, the suite and the rest), so one run reports every failure; none runs when the project could not be prepared.

The job summary shows the coverage of the suite, read from the Clover report `phpunit.xml` writes (with `pcov`), and with `min-coverage` set the suite must cover at least that percent of the code: see [Minimum coverage](../coverage.md) for the `phpunit.xml` to use.

With the suite and lint off, the `tests` job still runs (the audits, the `package.json` scripts), so its required check still reports. To turn the whole layer off, and its required check with it, set `tests: false`.

## Test database

Without `database`, the app is prepared on SQLite: `.env` (copied from `.env.example`) gets `DB_CONNECTION=sqlite` and `DB_DATABASE` pointing at `database/database.sqlite`, which is migrated. Only `.env` is written, so a `phpunit.xml` that sets `DB_CONNECTION=sqlite` and `DB_DATABASE=:memory:` keeps testing in memory.

When the tests must run on the production database, for features SQLite lacks (table permissions or triggers, partial indexes, full-text search), set `database: postgres`, `mysql` or `mariadb` (`sqlite` is the same as leaving it out). The tests job starts that server as a service (PostgreSQL 17, MySQL 8.4 or MariaDB 11.4), points the app at it and runs the migrations and the tests there:

| `database` | `DB_CONNECTION` | `DB_HOST` | `DB_PORT` | `DB_DATABASE` | `DB_USERNAME` / `DB_PASSWORD` |
| --- | --- | --- | --- | --- | --- |
| `postgres` | `pgsql` | `127.0.0.1` | `5432` | `app` | `app` / `app` |
| `mysql` | `mysql` | `127.0.0.1` | `3306` | `app` | `root` / `root` |
| `mariadb` | `mariadb` (Laravel 11+) | `127.0.0.1` | `3306` | `app` | `root` / `root` |

`DB_URL` is cleared, and the server's PDO extension (`pdo_pgsql` or `pdo_mysql`) is installed. The values go to `.env` and are also real environment variables of the job, which win over the `<env>` of `phpunit.xml`: its `DB_CONNECTION=sqlite`, `DB_DATABASE=:memory:` or a `*_testing` database need no change. Setup asks for it (`--database` answers it), starting from what the workflow file has.

The server is only for the tests job: Claude's sessions (`@claude`, Fix CI) prepare the app on SQLite, so migrations that need the server warn there and the tests that need it fail.

The database is never chosen for you, but when `phpunit.xml` (or `phpunit.xml.dist` without it) sets `DB_CONNECTION` to `pgsql`, `mysql` or `mariadb`, or `DB_URL` with one of those schemes (`pgsql`, `postgres` or `postgresql`, `mysql`, `mariadb`), in an `<env>` or `<server>` that is not commented out, and `database` is left out (or `sqlite`), the _Check phpunit.xml database_ step of `setup-laravel` warns that no server runs and names the input to set, e.g. `database: postgres`. `DB_URL` wins over `DB_CONNECTION`, and `<server>` over `<env>`, as in Laravel. `sqlite`, no `DB_CONNECTION` or `DB_URL`, or a `database` input give no warning, and a file that cannot be read only warns that it was not checked. Only `phpunit.xml` and `phpunit.xml.dist` at the root of the project are read: a `test-command` that passes another file with `-c` gets no warning. Claude's sessions, always on SQLite, turn the warning off (the `database-hint: false` input of `setup-laravel`).

### Server version

The server is PostgreSQL 17, MySQL 8.4 or MariaDB 11.4 (the images `postgres:17`, `mysql:8.4` and `mariadb:11.4`). To test on the version production runs, set `database-version` to the tag of the image, e.g. for PostgreSQL 15:

```yaml
      database: postgres
      database-version: "15"   # postgres:15; quoted, so YAML keeps it a string
```

Only digits and dots are accepted (`15`, `8.0`, `10.11`): any other value fails the run with an error, before the server starts. Setup does not ask for it: it keeps it when it rewrites the workflow file, and drops it when `database` changes, since it is a tag of one engine's image. Without a server (`database` left out or `sqlite`), it does nothing and only warns.

## Test scripts

The tests job runs the project's own scripts when they are defined, so CI, your machine and Claude run the tests the same way:

| Script | File | CI runs | Without it |
| --- | --- | --- | --- |
| `test` | `composer.json` | `composer test` | `php artisan test` (packages: `vendor/bin/pest`, otherwise `vendor/bin/phpunit`) |
| `typecheck` (or `types:check`, `type-check`) | `package.json` | `npm run typecheck` | skipped |
| `lint` (or `check`, as in the starter kits) | `package.json` | `npm run lint` | [ESLint](../lint.md#eslint-prettier-and-stylelint) when `package.json` declares `eslint` and an ESLint config exists, otherwise skipped |
| `test` | `package.json` | `npm run test` | skipped |
| `test:browser` | `composer.json` | `composer test:browser`, after the other tests | skipped (see [Browser tests](#browser-tests)) |

For example:

```json
{
    "scripts": {
        "test": [
            "@php artisan config:clear --ansi",
            "@php artisan test"
        ]
    }
}
```

```json
{
    "scripts": {
        "build": "vite build",
        "typecheck": "vue-tsc --noEmit",
        "lint": "eslint .",
        "test": "vitest run"
    }
}
```

- `package.json` scripts run with pnpm or yarn instead of npm when their lockfile is present. The placeholder `test` script written by `npm init` is ignored. `js: false` turns the three off.
- ESLint (without a `lint` or `check` script), Prettier and Stylelint also run, only checking, when `package.json` declares them, they have a config and no script runs them: on the files changed by the pull request or the merge queue group, every tracked file on other events, with the version the project installed. See [ESLint, Prettier and Stylelint](../lint.md#eslint-prettier-and-stylelint).
- An explicit `test-command` replaces `composer test`; `none` skips the test suite.
- Scripts must check, not fix, and exit when done: `eslint .`, not `eslint . --fix`; `vitest run`, not `vitest`. The job fails when the typecheck or lint script changes a tracked file. Recommended setup: [Lint](../lint.md).
- CI turns off Composer's 300-second script timeout. For long suites locally, start the script with `Composer\\Config::disableProcessTimeout`.
- Pint, PHPStan and Rector stay in the workflow (Pint checks only the files changed by the pull request, or by the merge queue group, and every file on other events), so CI does not run `composer lint` or similar scripts unless `lint-command` names them.
- Pint also checks Blade views (`--blade`) when `package.json` declares `prettier-plugin-blade` and Pint is 1.30+: Pint formats them with Prettier from `node_modules`, so the project needs `prettier`, `prettier-plugin-blade` and `prettier-plugin-tailwindcss` in its `devDependencies` (Pint names the versions it needs).

## Browser tests

Tests that drive the app in a real browser (e.g. [Pest's browser plugin](https://pestphp.com/docs/browser-testing), which uses Playwright) run apart from the test suite, which excludes them (e.g. a `Browser` test suite in `phpunit.xml`, out of the default one), through a `test:browser` script in `composer.json`:

```json
"scripts": {
    "test:browser": "@php vendor/bin/pest --testsuite=Browser"
}
```

With the script, the tests job runs it after the other tests, in the same job (so the required check covers it), against the assets [`setup-laravel`](../../.github/actions/setup-laravel/action.yml) built and the database of the tests, with `CI=true`. When `package.json` requires `playwright` or `@playwright/test`, Chromium, Pest's default browser, is installed first (`playwright install --with-deps chromium`, which adds a minute or two; a suite that runs on Firefox or WebKit installs them in its `test:browser` script); Pest's browser plugin needs the `playwright` npm package. In `project`, `e2e: false` turns it off (`browser: false` in `laravel-app-tests`), as it turns off the end-to-end tests of a [JavaScript app](../js/app-tests.md).

## Inputs

| Input             | Default            | Description                                                                               |
| ----------------- | ------------------ | ----------------------------------------------------------------------------------------- |
| `php-version`     | detected           | Override the PHP version                                                                  |
| `node-version`    | detected           | Override the Node version                                                                 |
| `pint`            | `true`             | Run `pint --test`: on the files changed by the pull request (Pint 1.20+) or the merge queue group, on every file on other events; Blade views included when `package.json` declares `prettier-plugin-blade` (Pint 1.30+) |
| `phpstan`         | `true`             | Run PHPStan when installed                                                                |
| `rector`          | `true`             | Run Rector in a dry run when installed and `rector.php` exists                            |
| `eslint` / `prettier` / `stylelint` | `true` | Run ESLint, Prettier (or `format:check`) and Stylelint (or `lint:css`) when the project installed them and no script runs them; see [ESLint, Prettier and Stylelint](../lint.md#eslint-prettier-and-stylelint) |
| `views`           | `true`             | Compile the Blade views (`php artisan view:cache`) and check the compiled PHP with `php -l`; the error points at the view |
| `lint-command`    | empty              | Extra lint command run after Pint, PHPStan and Rector, e.g. `composer lint:check`         |
| `audit`           | `true`             | Run `composer audit` and the Node audit on scheduled and manual runs, and on PRs that change their lockfile; `false` turns off both |
| `composer-audit` / `node-audit` | `true` | `false` turns off only `composer audit` or only the Node audit; see [Ignoring one advisory](#ignoring-one-advisory) |
| `test-command`    | detected           | Test command: `composer test` when defined, otherwise `php artisan test`; `none` skips it |
| `min-coverage`    | `0`                | Minimum coverage of the test suite, with `pcov`; the coverage is shown either way, and `0` never fails. See [Minimum coverage](../coverage.md) |
| `js`              | `true`             | Run the `typecheck` (or `types:check`, `type-check`), `lint` (or `check`) and `test` scripts of `package.json`, and [ESLint, Prettier and Stylelint](../lint.md#eslint-prettier-and-stylelint) when no script runs them |
| `typecheck` / `js-tests` | `true` | `false` skips the typecheck script (`typecheck`, `types:check` or `type-check`) or the `test` script of `package.json`, keeping the rest of the JavaScript checks |
| `browser`         | `true`             | Run the `test:browser` script of `composer.json` after the tests, when it is defined; see [Browser tests](#browser-tests). `project` passes its `e2e` input |
| `database`        | `none`             | Database of the tests: `postgres`, `mysql` or `mariadb` starts that server; `none` (or `sqlite`) is SQLite, and for a Symfony app the database of `.env.test`. See [Test database](#test-database) and, for Symfony, [its Test database](../php/app-tests.md#test-database) |
| `database-version` | empty | Server version of `database` (digits and dots, e.g. `16`); empty is PostgreSQL 17, MySQL 8.4 or MariaDB 11.4. See [Server version](#server-version) |
| `timeout-minutes` | `30`               | Job timeout                                                                               |

`project` passes every input but `timeout-minutes`; call `laravel-app-tests` on its own for it.
