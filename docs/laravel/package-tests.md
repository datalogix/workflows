# Laravel package tests

The `tests` job of [`package`](../reference.md#package) calls `laravel-package-tests`, and its check `pipeline / tests / tests` is required by the branch ruleset. Setting the package up: [Adding a Laravel package](package.md).

## What it does

For each combination of the matrix it:

1. With a database server (see [Databases](#databases)), starts it as a service and points the tests at it.
2. Sets up PHP with the requested extensions.
3. Restores the Composer cache.
4. Requires the Laravel version under test (`composer require laravel/framework:<version> --no-update`; skipped with `laravel: '[""]'`, which a [PHP package](../php/package-tests.md) gets) and runs `composer update --prefer-lowest` or `--prefer-stable`.
5. Runs the tests: `composer test` when `composer.json` defines it, otherwise `vendor/bin/pest` when Pest is installed, otherwise `vendor/bin/phpunit` (or `test-command`; `none` skips the matrix). See [Test scripts](app-tests.md#test-scripts).

Coverage is collected only on the newest combination (highest PHP and Laravel, `prefer-stable`, first OS and first database), with `pcov` by default, uploaded to Codecov (`coverage`) and checked against `min-coverage` (100% by default, see [Minimum coverage](../coverage.md)): the driver slows the tests down, and the other combinations would measure the same code. If `exclude` removes that combination, the run warns and coverage is neither reported nor checked. The other jobs run PHPUnit or Pest with `--no-coverage`, so a coverage report configured in `phpunit.xml` does not fail them with `failOnWarning`. With `composer test`, the flag is passed only when the script is a single PHPUnit or Pest command (e.g. `"test": "vendor/bin/pest"`). The package's `phpunit.xml.dist` must produce a Clover report: see the model in [Minimum coverage](../coverage.md#laravel-packages).

A separate `lint` job runs once, outside the matrix, on the highest PHP version of the matrix with `prefer-stable`:

- `pint --test`, when the package requires `laravel/pint` (`pint: false` turns it off): on a pull request only on the files it changes (`--diff`, Pint 1.20+), so existing style issues in untouched files do not block it, and in the merge queue only on the files of the queued group (compared with its base commit), so they do not block the queue either; on pushes, scheduled and manual runs on every file, so the default branch stays clean. With `prettier-plugin-blade` in `package.json` and Pint 1.30+, it also checks Blade views (`--blade`), installing Node and the package's Node dependencies first, as in an [app](app-tests.md#test-scripts);
- PHPStan, when the package requires `phpstan/phpstan` or Larastan (`phpstan: false` turns it off);
- Rector in a dry run (`rector process --dry-run`), when the package requires `rector/rector` and has `rector.php` (`rector: false` turns it off);
- `lint-command`, when set (e.g. `composer lint:check`).

Each one runs even when an earlier one failed, so one run reports every lint failure.

Setup asks for them like for an app, starting from what `composer.json` requires: see [Lint and test suite](app-tests.md#lint-and-test-suite).

A separate `js` job runs, once and without PHP, the scripts of `package.json` an [app](app-tests.md#test-scripts) runs: the first of `typecheck`, `types:check` and `type-check`, then `lint` (or `check`), then `test` (npm init's placeholder `test` script is skipped). Then ESLint (without a `lint` or `check` script), Prettier and Stylelint, when `package.json` declares them, they have a config and no script runs them: on the files changed by the pull request or the merge queue group, every tracked file on other events, with the version the package installed (see [ESLint, Prettier and Stylelint](../lint.md#eslint-prettier-and-stylelint)). Node and the dependencies are installed with [`setup-js`](../../.github/actions/setup-js/action.yml) (the version of `.nvmrc` or `.node-version`, otherwise the current LTS) only when there is something to run; without `package.json`, any of these scripts or any of these tools, the job passes without installing anything. The typecheck and lint must only check: the job fails when they change a tracked file (see [Lint](../lint.md#rules-for-every-project)). `js: false` turns the job off; setup asks when `package.json` has one of the scripts. A script that reads `vendor/`, such as a typecheck of pages that import the components of a PHP package, needs the Composer dependencies: `js-composer: true` installs them first, on the highest PHP of the matrix with `prefer-stable`.

With `variants`, a `variant: <name>` job runs the tests once more per variant, on the newest combination, with packages required or removed first: see [Variants](#variants).

With a `test:browser` script in `composer.json`, a `browser` job runs it once: see [Browser tests](#browser-tests).

A new push to a pull request cancels the previous run; runs on `main` always finish. The `all-checks` job (check `tests`) passes only when every other job (the matrix, `lint`, `js`, the variants and `browser`) passed or was skipped, so the required check does not depend on the matrix job names.

## Public API

With `api-check: true` (setup asks; `--api-check`), the lint job also runs, on pull requests, [`roave/backward-compatibility-check`](https://github.com/Roave/BackwardCompatibilityCheck) against the base branch: a removed public method, class or constant, a new required argument or a narrower type fails the check, with each break annotated on its line. The tool is installed in Composer's global folder, so it neither changes nor conflicts with the package's dependencies. It checks the PHP code only, not config keys or behavior: Claude's review covers those (see [Claude and the risk gate](package.md#claude-and-the-risk-gate-optional)).

A break that is meant to be (a major version) passes when the pull request declares it, as [releases](../releases.md) read it: `!` before the colon of the title or of a commit (`feat!: …`, `feat(auth)!: …`) or a `BREAKING CHANGE:` footer in a commit. The breaks then show as warnings, and the release is a major. A break the pull request does not declare fails, with a message asking to declare it or to keep the API compatible; after fixing only the title, push again or re-run the job, since editing the title does not run the tests. A failure of the tool itself fails the check either way.

Setup suggests the check on for a new Laravel or PHP package, and keeps the answer of an existing one.

## Variants

The matrix installs what `composer.json` requires, so an optional integration (a package the code supports when the app installs it, listed in `suggest`) is never tested, nor is the package without one it only suggests but requires in `require-dev`. `variants` runs the test suite again for each case:

```yaml
jobs:
  pipeline:
    uses: datalogix/workflows/.github/workflows/package.yml@v3
    secrets: inherit
    with:
      variants: '[{"name": "octane", "require": "laravel/octane"}, {"name": "no-livewire", "remove": "livewire/livewire"}]'
```

Each variant is a job named `variant: <name>`, on the newest combination of the matrix (highest PHP and Laravel, `prefer-stable`, first OS). Before `composer update` it runs `composer remove` for each package of `remove` (from `require` or `require-dev`, wherever `composer.json` has it; one it does not have fails the job) and `composer require --dev` with the packages of `require`, which can carry a version constraint (`laravel/octane:^2.0`). `require` and `remove` are space-separated lists, and a variant needs at least one of them. The tests run with the same command as the matrix (`test-command`), always without coverage. The variants are part of `all-checks`, so a failing one blocks the pull request like the matrix; an empty list (the default) runs none.

Two optional keys change how a variant runs:

- `args`: arguments added after the test command, e.g. `"args": "--group octane"` to run only the tests of the integration (with `composer test`, they go after `--`, so they reach Pest or PHPUnit).
- `lowest: true`: the variant also runs on the lowest combination of the matrix (lowest PHP and Laravel, `prefer-lowest`), in a job named `variant: <name> (lowest)`, so the lowest version of the integration the package allows is tested too.

```yaml
      variants: '[{"name": "inertia", "require": "inertiajs/inertia-laravel", "args": "--group inertia", "lowest": true}]'
```

## Browser tests

Tests that drive the package in a real browser (e.g. [Pest's browser plugin](https://pestphp.com/docs/browser-testing), which uses Playwright: a Livewire component with its Alpine code) need a browser the matrix does not install, so they run apart. The package keeps them out of its default test suite (e.g. a `Browser` test suite in `phpunit.xml`, excluded from the default one) and defines a `test:browser` script in `composer.json`:

```json
"scripts": {
    "test": "@php vendor/bin/pest",
    "test:browser": "@php vendor/bin/pest --testsuite=Browser"
}
```

The `browser` job then runs, once, on the newest combination of the matrix (highest PHP and Laravel, `prefer-stable`, SQLite) on `ubuntu-latest`, without coverage:

1. Sets up PHP and installs the dependencies as the matrix does.
2. Installs Node and the dependencies of `package.json` with [`setup-js`](../../.github/actions/setup-js/action.yml), when there is one.
3. When `package.json` requires `playwright` or `@playwright/test`, installs Chromium, Pest's default browser (`playwright install --with-deps chromium`, which adds a minute or two); a suite that runs on Firefox or WebKit installs them in its `test:browser` script. Pest's browser plugin needs the `playwright` npm package, so require it in `package.json`.
4. Runs `composer test:browser`, with `CI=true`.

Without the script, the job passes after the checkout, installing nothing. It is part of `all-checks`, so a failing browser test blocks the pull request. `browser: false` turns it off.

A plugin that needs a newer PHP than the package supports (Pest's browser plugin needs PHP 8.4) can be installed by the script itself rather than `composer.json`, since the job runs on the highest PHP version of the matrix.

## Databases

The matrix runs on SQLite, the package's own connection: nothing is set for it. A package that generates SQL (query builders, migrations, schema helpers) can break on one engine and pass on another, so `database` lists the databases the suite runs on, like the PHP and Laravel versions:

```yaml
jobs:
  pipeline:
    uses: datalogix/workflows/.github/workflows/package.yml@v3
    secrets: inherit
    with:
      database: '["sqlite", "mysql", "postgres"]'
```

Each database is an axis of the matrix, so every combination runs once per database, as its own job; a server's jobs have its name at the end (`P8.6 - L^13.0 - prefer-stable - ubuntu-latest - mysql`), SQLite's keep today's names. `sqlite`, `postgres`, `mysql` and `mariadb` are accepted; another value fails its jobs with an error. Each server job starts its own service, with the images and credentials of an [app's tests](app-tests.md#test-database) (PostgreSQL 17, MySQL 8.4 or MariaDB 11.4), installs the server's PDO extension (`pdo_pgsql` or `pdo_mysql`) and passes the connection to the tests as environment variables:

| `database` | `DB_CONNECTION` | `DB_HOST` | `DB_PORT` | `DB_DATABASE` | `DB_USERNAME` / `DB_PASSWORD` |
| --- | --- | --- | --- | --- | --- |
| `postgres` | `pgsql` | `127.0.0.1` | `5432` | `app` | `app` / `app` |
| `mysql` | `mysql` | `127.0.0.1` | `3306` | `app` | `root` / `root` |
| `mariadb` | `mariadb` (Laravel 11+) | `127.0.0.1` | `3306` | `app` | `root` / `root` |

Real environment variables win over the `<env>` of `phpunit.xml` (unless it has `force="true"`), so a `DB_CONNECTION=testing` or `:memory:` there needs no change, and Testbench's database config reads them. A package that picks the connection itself (e.g. `$app['config']->set('database.default', 'testing')` in `defineEnvironment` or `getEnvironmentSetUp`) must read `DB_CONNECTION` instead, e.g. `env('DB_CONNECTION', 'testing')`, or every job still runs on SQLite. The database is empty: the package's tests run their migrations (e.g. `RefreshDatabase` or `defineDatabaseMigrations`). Coverage is collected on the first database of the list, and the [variants](#variants) run on SQLite. The server version cannot be chosen yet.

Every database multiplies the matrix. When the first one is enough to test the versions, `database-on: newest` runs each database after the first only once, on the newest combination (highest PHP and Laravel, `prefer-stable`, the first Linux runner of `os`), as entries added to `exclude`; the first database still runs on every combination and gets the coverage report. `matrix`, the default, runs every database on every combination.

```yaml
      database: '["sqlite", "mysql", "postgres", "mariadb"]'
      database-on: newest
```

The servers run only on Linux runners, the only ones with services: with Windows or macOS in `os`, their combinations with a server leave the matrix (added to `exclude`, with a notice), and those runners test on SQLite. A list without `sqlite` needs a Linux runner in `os`.

Setup asks for the databases when the tests run (`--database sqlite,mysql,postgres` answers it), starting from what the workflow file has, keeping its order (the first database gets the coverage report) and adding new ones last, and writes `database` unless the answer is SQLite only. A `database` it cannot read (not a JSON list, or an expression) is kept as written, and a value it does not know is dropped, each with a warning.

## Customizing the matrix

All matrix inputs are JSON strings. For example, a package that only supports Laravel 13 on PHP 8.3+:

```yaml
jobs:
  pipeline:
    uses: datalogix/workflows/.github/workflows/package.yml@v3
    secrets: inherit
    with:
      php: '["8.3", "8.4", "8.5", "8.6"]'
      laravel: '["^13.0"]'
      exclude: "[]"
```

A package that still supports Laravel 11 adds it back with `laravel: '["^11.0", "^12.0", "^13.0"]'`.

An `exclude` entry's `laravel` stands for its major: `^13.0` also removes `^13.40`, so a package that tests the lowest minor versions it requires (`laravel: '["^12.71", "^13.40"]'`) keeps the default exclusions without repeating them. See all inputs in [`package`](../reference.md#package).

## Inputs

| Input             | Default                                                                | Description                                                             |
| ----------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `php`             | `["8.2", "8.3", "8.4", "8.5", "8.6"]`                                  | PHP versions (JSON)                                                     |
| `laravel`         | `["^12.0", "^13.0"]`                                                   | Laravel versions (JSON); `[""]` installs no framework                    |
| `stability`       | `["prefer-lowest", "prefer-stable"]`                                   | Composer stability (JSON)                                               |
| `exclude`         | Laravel 13 on PHP 8.2; Laravel 12 on PHP 8.6; `prefer-lowest` on PHP 8.4, 8.5 and 8.6 | Matrix exclusions (JSON); an entry's `laravel` matches every version of its major |
| `database`        | `["sqlite"]`                                                           | Databases (JSON): `sqlite`, `postgres`, `mysql` and `mariadb`, each server as a service; see [Databases](#databases) |
| `database-on` | `matrix` | Where the databases after the first run: `matrix` (every combination) or `newest` (only the newest combination); see [Databases](#databases) |
| `os`              | `["ubuntu-latest"]`                                                    | Runners (JSON)                                                          |
| `extensions`      | `dom, curl, libxml, mbstring, zip, pcntl, pdo, sqlite, pdo_sqlite, gd` | PHP extensions                                                          |
| `test-command`    | `composer test`, else `vendor/bin/pest`, else `vendor/bin/phpunit`     | Test command; `none` skips the matrix                                   |
| `coverage`        | `true`                                                                 | Upload coverage to Codecov from the newest combination of the matrix    |
| `min-coverage`    | `100`                                                                  | Minimum coverage on that combination; `0` turns the check off. See [Minimum coverage](../coverage.md) |
| `coverage-driver` | `pcov`                                                                 | `pcov` or `xdebug`                                                      |
| `timeout-minutes` | `30`                                                                   | Timeout per job                                                         |
| `pint`            | `true`                                                                 | Run `pint --test`: on the files changed by the pull request (Pint 1.20+) or the merge queue group, on every file on other events; Blade views included when `package.json` declares `prettier-plugin-blade` (Pint 1.30+) |
| `phpstan`         | `true`                                                                 | Run PHPStan once when `composer.json` requires it                       |
| `rector`          | `true`                                                                 | Run Rector in a dry run once when `composer.json` requires `rector/rector` and `rector.php` exists |
| `eslint` / `prettier` / `stylelint` | `true` | Run ESLint, Prettier (or `format:check`) and Stylelint (or `lint:css`) in the `js` job when the package installed them and no script runs them; see [ESLint, Prettier and Stylelint](../lint.md#eslint-prettier-and-stylelint) |
| `lint-command`    | empty                                                                  | Extra lint command, run once after Pint, PHPStan and Rector             |
| `api-check` / `api-check-version` | `false` / empty | Check the public API on pull requests (see [Public API](#public-api)); the Composer version constraint of `roave/backward-compatibility-check`, the latest when empty |
| `drafts`          | `true`                                                                 | `false`: a draft pull request runs nothing, and the tests run once it is marked ready for review (setup asks; `--no-drafts`) |
| `js`              | `true`                                                                 | Run the `typecheck` (or `types:check`, `type-check`), `lint` (or `check`) and `test` scripts of `package.json`, and [ESLint, Prettier and Stylelint](../lint.md#eslint-prettier-and-stylelint) when no script runs them, once, in the `js` job; see [What it does](#what-it-does) |
| `typecheck` / `js-tests` | `true` | `false` skips the typecheck script (`typecheck`, `types:check` or `type-check`) or the `test` script of `package.json` in the `js` job, keeping the rest of the JavaScript checks |
| `js-composer` | `false` | Install the Composer dependencies (highest PHP of the matrix, `prefer-stable`) in the `js` job before the `package.json` scripts, for scripts that read `vendor/`; see [What it does](#what-it-does) |
| `variants`        | `[]`                                                                   | Extra test runs on the newest combination, each with a `name` and the packages to `require` and/or `remove` first, optional `args` for the test command and `lowest: true` to also run on the lowest combination (JSON); see [Variants](#variants) |
| `browser`         | `true`                                                                 | Run the `test:browser` script of `composer.json` once, in the `browser` job, when it is defined; see [Browser tests](#browser-tests) |

Secret: `CODECOV_TOKEN` (optional).
