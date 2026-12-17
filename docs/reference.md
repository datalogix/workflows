# Reference

All inputs are optional unless marked required. Pass them with `with:` in the calling workflow.

## `project`

The workflow projects call ([`examples/project.yml`](../examples/project.yml)). Each job below calls one of the other workflows. They can also be called on their own with the inputs listed in their sections, but only `project` (and `package`, for packages) is documented and set up by the setup command: the required checks of the branch ruleset assume its job names.

| Input                                                             | Default                        | Description                                                              |
| ----------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------ |
| `stack`                                                           | `laravel`                      | Stack of the project, `laravel`, [`php`](php/app.md) (Symfony and plain PHP apps) or [`js`](js/app.md) (Next, Nuxt, Vue and React built with Vite, JavaScript libraries; another one fails the run), which picks its tests, the environment prepared for Claude, the Claude plugins (`core@datalogix` and `ci@datalogix` with `laravel@datalogix`, `php@datalogix` or `js@datalogix`) and the default high-risk paths. Deploys: `forge` and `cloud` with `laravel`, `forge` with `php`, `vercel` and `netlify` with `js` |
| `tests` / `claude` / `review` / `security-review` / `risk-gate` / `fix-ci` / `fix-security` | `true` (`risk-gate`: `false`) | Turn each layer on or off; `tests`, `security-review` and `risk-gate` have required checks, so run `protect` again after changing them. `claude` is [`claude`](#claude) on issues and pull requests (`@claude`, the `claude` and `claude-plan` labels); `fix-ci` and `fix-security` only run with it |
| `php-version` / `node-version`                                    | detected                       | Override the environment versions                                        |
| `pint` / `phpstan` / `rector`                                     | `true`                         | Run Pint (on the files changed by the pull request, or the merge queue group; on every file on pushes, scheduled and manual runs; Blade views included with `prettier-plugin-blade` in `package.json`), PHPStan and Rector (dry run, with `rector.php`) when they are installed; see [Lint and test suite](laravel/app-tests.md#lint-and-test-suite) |
| `eslint` / `prettier` / `stylelint`                               | `true`                         | Run ESLint, Prettier (or the `format:check` script) and Stylelint (or `lint:css`) when the project installed them and no script runs them; `false` turns one off. See [ESLint, Prettier and Stylelint](lint.md#eslint-prettier-and-stylelint) |
| `views`                                                           | `true`                         | Compile the Blade views and check the compiled PHP with `php -l` (Laravel apps); see [Lint and test suite](laravel/app-tests.md#lint-and-test-suite) |
| `lint-command`                                                    | empty                          | Extra lint command run after Pint, PHPStan and Rector, e.g. `composer lint:check` |
| `test-command`                                                    | detected                       | Test command, `none` skips the test suite; see [Test scripts](laravel/app-tests.md#test-scripts) (with `php`, [Test command](php/app-tests.md#test-command)) |
| `min-coverage`                                                    | `0`                            | Minimum coverage of the test suite (PHP with `laravel`, the `test` script with `js`), in percent of statements, methods and conditionals; the coverage is shown in the job summary either way, and `0` never fails. See [Minimum coverage](coverage.md) |
| `js`                                                              | `true`                         | Run the `typecheck` (or `types:check`, `type-check`), `lint` (or `check`) and `test` scripts of `package.json`, and [ESLint, Prettier and Stylelint](lint.md#eslint-prettier-and-stylelint) when no script runs them; see [Lint](lint.md) |
| `typecheck`                                                       | `true`                         | Run the typecheck script of `package.json` (`typecheck`, `types:check` or `type-check`); `false` skips only it |
| `js-tests`                                                        | `true`                         | `stack: laravel` or `php`: run the `test` script of `package.json`; `false` skips only it (the PHP tests are `test-command`; with `stack: js` the JavaScript tests are `test-command` too) |
| `e2e`                                                             | `true`                         | Run the tests in a browser: with `stack: js` the `test:e2e` script after the build (see [JavaScript app tests](js/app-tests.md)), with `laravel` and `php` the `test:browser` script of `composer.json` after the tests (see [Browser tests](laravel/app-tests.md#browser-tests)) |
| `audit`                                                           | `true`                         | Audit the dependencies (`composer audit`, and the Node audit on high and critical advisories) on scheduled and manual runs, and on pull requests that change their lockfile; `false` turns off every audit (see [Dependency audits](laravel/app-tests.md#dependency-audits)) |
| `composer-audit` / `node-audit`                                   | `true`                         | `false` turns off only `composer audit` or only the Node audit; to ignore one advisory instead, see [Ignoring one advisory](laravel/app-tests.md#ignoring-one-advisory) |
| `database`                                                        | `none`                         | `stack: laravel` or `php`: `postgres`, `mysql` or `mariadb` starts that server for the tests and points a Laravel app's `DB_*` variables (see [Test database](laravel/app-tests.md#test-database)) or a Symfony app's `DATABASE_URL` (see [Test database](php/app-tests.md#test-database)) at it; `none` (or `sqlite`) is the stack's default: SQLite for Laravel, the database of `.env.test` for Symfony |
| `database-version`                                                | empty                          | The server version of `database` (the image tag: digits and dots, e.g. `16` or `8.0`), to match production; empty is PostgreSQL 17, MySQL 8.4 or MariaDB 11.4. A Symfony app's `DATABASE_URL` uses it as `serverVersion` |
| `update-stacked`                                                  | `false`                        | On a push to a pull request, merge its branch into the open pull requests based on it, and comment on one that conflicts; needs the release GitHub App (see [`update-stacked`](#update-stacked)) |
| `model` / `plan-model` / `fix-ci-model`                           | `opus` / `best` / `sonnet`     | Models for replies, implementation, reviews and incident analysis / plans / CI fixes |
| `extra-instructions`                                              | empty                          | Extra instructions given to every Claude workflow (no double quotes: `check` reports one); prefer `CLAUDE.md` |
| `allowed-bots`                                                    | empty                          | Bots that may start Claude (label, assignment, `@claude`), comma-separated logins, e.g. `my-app[bot]` (a GitHub App that opens issues and labels them `claude`); a bot is not a collaborator, so without it its runs are skipped. `*` allows every bot and is not recommended |
| `code-review-ref`                                                 | empty                          | Commit, tag or branch of `anthropics/claude-code` that the review installs the `code-review` plugin from; empty uses the latest (see [`claude-review`](#claude-review)) |
| `review-max-turns`                                                | `80`                           | Maximum turns of Claude's review; a review that reaches it fails and says so on the pull request (see [`claude-review`](#claude-review)) |
| `language`                                                        | `en`                           | Language of what is written for the team (issues, pull requests, comments, commits; no double quotes: `check` reports one): Claude writes in any language; the fixed texts of issues, comments, pull requests and labels exist in `en` and `pt-BR` (any value starting with `pt`), other languages get `en`; setup suggests the language of the repository (a rule of its `CLAUDE.md`, else its `README.md`), `en` when it finds none |
| `security-fail-on`                                                | `high`                         | Lowest security finding severity that fails the check                    |
| `security-keep-findings`                                          | `true`                         | Keep the security findings in the review comment, numbered, until a later review finds them resolved (see [`claude-security-review`](#claude-security-review)) |
| `fix-security-on`                                                 | `high`                         | With `fix-security`, Claude fixes the open security findings at `fix-security-on` or above of its own pull requests, with a regression test, up to 2 fix commits (see [`claude-fix-security`](#claude-fix-security)) |
| `approvals-medium` / `approvals-high`                             | `1` / `1`                      | Human approvals for medium and high risk pull requests                   |
| `count-author`                                                    | `false`                        | Count a human author with write access as one approval (solo maintainers) |
| `security-approval-on`                                            | `none`                         | Lowest severity of an open security finding (`none`, `high`, `medium` or `low`) that makes the risk gate require an approval by someone other than the author, even with `count-author`; the security check itself does not fail. Needs `security-keep-findings` |
| `extra-high-risk-paths`                                           | empty                          | More patterns (one per line) that make a pull request high risk, added to the risk gate's defaults (e.g. `app/Services/Payment/*`) |
| `warn-edited-migrations`                                          | `true`                         | The risk gate marks a pull request that changes, renames or removes a migration already on the base branch as high risk, with a warning on the file: it does not run again on databases that already ran it (see [`risk-gate`](#risk-gate)) |
| `deploy`                                                          | `none`                         | Deploy the default branch with `forge`, `cloud`, [`vercel`](deploy.md#vercel) or [`netlify`](deploy.md#netlify) (the ones setup offers for `stack: js`; with `production-branch`, the production branch goes to production) |
| `staging`                                                         | `true`                         | Deploy and watch `staging` before `production`                           |
| `production`                                                      | `auto`                         | `auto` after staging (with `production-branch`, on each push to the production branch), or `manual` (only on Run workflow) |
| `production-branch`                                               | empty                          | Branch deployed to production (e.g. `main`); the default branch then deploys only staging. List both branches in `push.branches` (e.g. `[develop, main]`; setup does). See [Production branch](deploy.md#production-branch) |
| `settle-seconds`                                                  | `0`                            | Wait after triggering a deploy or rollback before watching; `0` uses 120 on Forge and 300 on Laravel Cloud. Vercel and Netlify follow the build until it is live, for at most this (`0`: 900) |
| `watch-minutes`                                                   | `3`                            | Minutes each environment is watched after a deploy                       |
| `staging-watch-minutes`                                           | `0`                            | Minutes staging is watched, so production follows sooner (e.g. `1`); `0` uses `watch-minutes` |
| `github-deployments`                                              | `true`                         | Record each deploy and rollback in the repository's **Deployments**; `false` still uses the environments' secrets, variables and required reviewers |
| `monitoring`                                                      | `nightwatch`                   | Monitoring service of the app: `nightwatch`, `sentry`, `inspector` or `none`. Its problems become issues (with `incidents`; never with `none`), the issue of a failed deploy names it, and Nightwatch marks each deploy on Forge. See [Production errors](production-errors.md) |
| `incidents`                                                       | `true`                         | Turn monitoring problems into GitHub issues analyzed by Claude           |
| `incident-environments`                                           | `["production", "staging"]`    | Monitoring environments whose problems become GitHub issues (JSON)       |
| `incident-types`                                                  | `["exception", "performance"]` | Problem types that become GitHub issues (JSON)                           |

| Event                                                    | Jobs                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------ |
| `issues`, `issue_comment`, `pull_request_review_comment` | `claude` (with the `claude` input); `rollback` when the `rollback` label is added to an issue with `env:staging` or `env:production` |
| `pull_request_review`                                    | `claude`, `gate`                                                         |
| `pull_request`                                           | `tests`, `review`, `security`, `gate`, and `fix-ci` when the tests fail  |
| `merge_group`                                            | `tests`, `security`, `gate`                                              |
| `push` to the default branch, `workflow_dispatch`        | `tests`, then `staging` and `production` when `deploy` is set (`production` on push only with `production: auto`); with `production-branch`, `staging` and, on push, `promote` |
| `push` to the `production-branch`, `workflow_dispatch` on it | `tests`, then `production` (on push only with `production: auto`); on push, `promote` |
| `schedule`                                               | `tests` (weekly, with `composer audit` and the Node audit)              |
| `repository_dispatch` (`incident`)                       | `incident`                                                               |

`fix-ci` runs in the same workflow run as the tests, right after them, so the project needs no `workflow_run` trigger.

Secrets: `CLAUDE_CODE_OAUTH_TOKEN` (required); `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY` (optional, with `production-branch`). With `deploy`, per environment: the `DEPLOY_HOOK` secret, the `HEALTH_URL` variable and the optional `NIGHTWATCH_TOKEN` secret (see [`deploy`](#deploy)).


## `package`

The workflow packages call ([`examples/package.yml`](../examples/package.yml), see [Laravel packages](laravel/package.md), [PHP packages](php/package.md) and [JavaScript libraries](js/package.md)). Its `tests` job calls [`laravel-package-tests`](laravel/package-tests.md#inputs) with the same inputs and defaults (with `stack: php`, an empty Laravel axis, `laravel: '[""]'`, so `laravel` is ignored), or with `stack: js` [`node-package-tests`](js/package-tests.md#inputs) (with `node`, `os`, `test-command`, `min-coverage`, `lint-command` and `timeout-minutes`), plus:

| Input   | Default | Description                                                                                |
| ------- | ------- | ------------------------------------------------------------------------------------------ |
| `stack` | `laravel` | Stack of the package, which picks its tests: `laravel`, `php` (a [PHP package without Laravel](php/package.md)) or `js` (another one fails the run) |
| `tests` | `true`  | Run the test suite (`laravel` and `php`: across the matrix, Pint, PHPStan, Rector, the lint command and, once, the `package.json` scripts of `js`); it has the required check `pipeline / tests / tests`, so run `protect` again after changing it |
| `drafts` | `true` | Run the tests on draft pull requests; `false` runs them once the pull request is marked ready for review, so the workflow file's `pull_request` event needs `ready_for_review` among its types (setup writes it, and `check` warns without it). Claude's code review and security review skip drafts either way |
| `database` | `["sqlite"]` | `laravel`: databases of the matrix (JSON list of `sqlite`, `postgres`, `mysql` and `mariadb`), each server as a service of its own jobs, with its connection in the `DB_*` variables; see [Databases](laravel/package-tests.md#databases). `php` and `js` run on SQLite |
| `database-on` | `matrix` | `laravel`: where the databases after the first run, `matrix` (every combination) or `newest` (only the newest combination of the matrix); see [Databases](laravel/package-tests.md#databases) |
| `api-check` | `false` | `laravel` and `php`: on pull requests, fail on changes that break the public API compared with the base branch (`roave/backward-compatibility-check`), unless the pull request declares a breaking change (`feat!:` or a `BREAKING CHANGE:` footer); `js`: check what the library publishes (`publint`, `@arethetypeswrong/cli`). See [Public API](laravel/package-tests.md#public-api) |
| `api-check-version` | empty | `laravel` and `php`, with `api-check`: Composer version constraint of `roave/backward-compatibility-check` (e.g. `^8.0`); empty installs the latest |
| `publint-version` / `attw-version` | empty | `js`, with `api-check`: npm versions of `publint` and `@arethetypeswrong/cli` (e.g. `0.3`); empty runs the latest |
| `audit` / `node-audit` | `true` | `js`: audit the dependencies (high and critical advisories) on pull requests that change the lockfile, and on scheduled and manual runs; `false` turns it off |

The Claude layers ([Claude and the risk gate](laravel/package.md#claude-and-the-risk-gate)) are on by default and the risk gate off, as in apps; the [releases](releases.md) are off:

| Input | Default | Description |
| --- | --- | --- |
| `claude` | `true` | [`claude`](#claude) on issues and pull requests (`@claude`, the `claude` and `claude-plan` labels), and with `fix-ci` [`claude-fix-ci`](#claude-fix-ci) on Claude's own pull requests when the tests fail |
| `fix-ci` | `true` | With `claude`: Claude fixes the failed tests of its own pull requests; `false` turns off only that, keeping the rest of `claude` |
| `review` | `true` | [`claude-review`](#claude-review) once per pull request |
| `security-review` | `true` | [`claude-security-review`](#claude-security-review) on every push, with the required check `pipeline / security / security`; run `protect` again after changing it |
| `risk-gate` | `false` | [`risk-gate`](#risk-gate) with the patterns of a package of the stack, and the required check `pipeline / gate / gate`; run `protect` again after changing it |
| `release` | `false` | [`package-release`](#package-release) on pushes after the tests passed |
| `approvals-medium` / `approvals-high` / `count-author` / `extra-high-risk-paths` / `warn-edited-migrations` | `1` / `1` / `false` / empty / `true` | As for apps, with `risk-gate` (`warn-edited-migrations`: Laravel packages only) |
| `model` / `plan-model` / `fix-ci-model` | `opus` / `best` / `sonnet` | Models of the Claude layers, as for apps |
| `extra-instructions` | empty | Extra instructions given to every Claude workflow (no double quotes: `check` reports one) |
| `allowed-bots` | empty | Bots that may start Claude (label, assignment, `@claude`), comma-separated logins, e.g. `my-app[bot]` (a GitHub App that opens issues and labels them `claude`); a bot is not a collaborator, so without it its runs are skipped. `*` allows every bot and is not recommended |
| `code-review-ref` | empty | As for apps: the version of the `code-review` plugin, the latest when empty |
| `review-max-turns` | `80` | As for apps: the maximum turns of Claude's review |
| `update-stacked` | `false` | As for apps (see [`update-stacked`](#update-stacked)) |
| `language` | `en`    | Language of what Claude writes for the team |
| `fix-security` / `fix-security-on` | `true` / `high` | As for apps, with `claude` and `security-review` |
| `security-fail-on` | `high` | Lowest security finding severity that fails the check (`high`, `medium`, `low` or `none`) |
| `security-keep-findings` | `true` | As for apps, with `security-review`; the comment mentions `@claude` only with `claude` on |
| `security-approval-on` | `none` | As for apps, with `risk-gate` and `security-review` |

The Claude jobs that write or review code get a rule in front of `extra-instructions`: keep the package's public API compatible.

GitHub checks the permissions of every job of `package` when the run starts, even of a layer that is off, so the package's workflow file grants them all: `contents`, `pull-requests` and `issues` write, `actions` read and `id-token` write; each job asks only for its own, and the tests keep `contents: read`. The file has `pull_request` with `ready_for_review` (the code review skips drafts, so a draft is reviewed once it is ready) and only the events of the layers that are on: `issues` (`assigned`, `labeled`), `issue_comment` and `pull_request_review_comment` (`created`) for `claude`, and `pull_request_review` (`submitted`, `dismissed`) for `claude` and the risk gate. `check` reports a file that lacks those permissions, or the events of a layer that is on.

Secrets, passed with `secrets: inherit`: `CODECOV_TOKEN` (optional), `CLAUDE_CODE_OAUTH_TOKEN` (with a Claude layer on), and with `release` the ones of [`package-release`](#package-release).


## `package-release`

The releases of a package ([Package releases](releases.md)), called by the `release` job of [`package`](#package) with `release: true` (setup writes it with `--release`). That job runs on pushes after the tests passed, with `contents` and `pull-requests` write, and `id-token` write (npm's trusted publishing and provenance). On the default branch, it opens or updates the release pull request (`datalogix/release`), and on the push that merges it, tags the merge commit and creates the GitHub release; for `js`, a second job publishes the tag to npm.

| Input | Default | Description |
| --- | --- | --- |
| `stack` | `laravel` | Stack of the package; `js` also writes the version to `package.json` and publishes to npm |
| `language` | `en`    | Language of the release pull request and of the changelog headings |

Secrets: `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY` (the [release GitHub App](organization-setup.md#6-create-the-release-github-app), with Contents: read and write, so the release pull request runs its checks), `NPM_TOKEN` (optional, `js`: without it, npm's trusted publishing), passed with `secrets: inherit`.


## `laravel-app-tests`

The tests of a Laravel app: see [Laravel app tests](laravel/app-tests.md#inputs).

## `node-app-tests`

The tests of a JavaScript app (`stack: js`): see [JavaScript app tests](js/app-tests.md#inputs).

## `laravel-package-tests`

The tests of a Laravel package: see [Laravel package tests](laravel/package-tests.md#inputs).

## `node-package-tests`

The tests of a JavaScript or TypeScript library: see [JavaScript library tests](js/package-tests.md#inputs).

## `claude`

| Input                                     | Default                                                                                          | Description                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `model`                                   | `opus`                                                                                           | Model for replies and implementation                                      |
| `plan-model`                              | `best`                                                                                           | Model for plans                                                           |
| `max-turns` / `timeout-minutes`           | `80` / `90`                                                                                      | Limits for replies and implementation                                     |
| `plan-max-turns` / `plan-timeout-minutes` | `40` / `30`                                                                                      | Limits for plans                                                          |
| `trigger-phrase`                          | `@claude`                                                                                        | Mention that triggers Claude in comments and reviews (not in issue titles or bodies) |
| `label`                                   | `claude`                                                                                         | Label that triggers an implementation                                     |
| `plan-label`                              | `claude-plan`                                                                                    | Label that triggers a plan                                                |
| `assignee`                                | empty                                                                                            | Username that triggers Claude when assigned to an issue                   |
| `branch-name-template`                    | `{{prefix}}{{entityNumber}}-{{description}}-{{timestamp}}`                                       | Branch name for implementations                                           |
| `commit-signing`                          | `false`                                                                                          | Sign commits through the GitHub API (no rebase or complex git operations) |
| `allowed-bots`                            | empty                                                                                            | Bots that may run Claude (by label, assignment or `@claude`), comma-separated (with or without `[bot]`), or `*`; a bot is not a collaborator, so the write access check passes it only when named here, and Claude then runs with write access on what it wrote |
| `php-version` / `node-version`            | detected                                                                                         | Override the environment versions                                         |
| `extra-instructions`                      | empty                                                                                            | Extra instructions for this project (no double quotes)                    |
| `language`                                | `en`                                                                                             | Language of what Claude writes for the team (e.g. `en`, `pt-BR`; no double quotes) |
| `allowed-tools`                           | `Read,Write,Edit,MultiEdit,Grep,Glob,Bash(*),mcp__laravel-boost__*`                              | Tools Claude may use                                                      |
| `disallowed-tools`                        | force push (`-f`, `--force*`, a `+` refspec) and branch deletion (`-d`, `--delete`, `--mirror`, `--prune`) in any position, `gh api` writes (`-X`, `--method`, `-f`, `-F`, `--field`, `--raw-field`, `--input`; reads stay allowed), `gh pr merge`, `gh pr review`, `gh release`, `gh repo`, `gh secret` | Tools Claude may never use; `claude-fix-ci` and `claude-fix-security` have the same default |
| `plugin-marketplaces` / `plugins`         | empty                                                                                            | Extra marketplaces, besides this repository's at the workflows' version (always added), and extra plugins, besides `core@datalogix`, `ci@datalogix` and the stack's (always installed) |
| `stack`                                   | `laravel`                                                                                        | `laravel` or `js`: the environment prepared for Claude (`setup-laravel` or `setup-js`) and the commands and conventions skill of its plugin (`<stack>@datalogix`, which `plugins` must list). The other Claude workflows and `incident` take it too |
| `show-full-output`                        | `false`                                                                                          | Print Claude's full output in the logs (may expose secrets)               |

Secret: `CLAUDE_CODE_OAUTH_TOKEN` (required).

## `claude-review`

Reviews a pull request. `project` calls it once, when the pull request is opened, reopened or marked ready for review; later pushes are not reviewed again (comment `@claude` for another review). The security review still runs on every push, unless the pull request changes only documentation or its changes are the same as in the last passing review (see [`claude-security-review`](#claude-security-review)). With [`production-branch`](deploy.md#production-branch), `project` skips the release and sync pull requests between the two branches; hotfix pull requests to the production branch are reviewed.

| Input                             | Default                                | Description                                            |
| --------------------------------- | -------------------------------------- | ------------------------------------------------------ |
| `model`                           | `opus`                                 | Review model                                           |
| `skip-label`                      | `no-review`                            | Pull requests with this label are not reviewed         |
| `ignored-authors`                 | `["dependabot[bot]", "renovate[bot]"]` | Authors that are not reviewed (JSON), unless someone else pushed the commits |
| `allowed-bots`                    | `*`                                    | Bots whose pull requests are reviewed                  |
| `extra-instructions`              | empty                                  | Extra instructions for this project (no double quotes) |
| `language`                        | `en`                                   | Language of what Claude writes for the team (e.g. `en`, `pt-BR`; no double quotes) |
| `plugin-marketplaces` / `plugins` | same as `claude`                       | Extra Claude Code plugins, besides `code-review` and those of `claude`       |
| `code-review-ref`                 | empty                                  | Commit, tag or branch of `anthropics/claude-code` to install the `code-review` plugin from; empty uses the latest on every run |
| `max-turns` / `timeout-minutes`   | `80` / `30`                            | Limits of Claude's review step (`project` and `package` pass `review-max-turns` as `max-turns`) |

A review that fails (it reaches `max-turns` or `timeout-minutes`, or the action errors) gets a comment on the pull request saying it did not finish, with a link to the run, from a `warn` job that needs `issues: write`; a review cancelled by a newer run does not.

Secret: `CLAUDE_CODE_OAUTH_TOKEN` (required).

## `claude-security-review`

Runs on every push to a pull request. A pull request whose changes, taken as a whole, are only Markdown files is not reviewed: the comment says so and the check passes. Markdown under `.github/`, `.claude/` or `resources/`, and any `CLAUDE.md` or `AGENTS.md`, counts as code, as does a deleted or renamed file; a push of documentation on top of code is still reviewed. A push that leaves the changes of the pull request as they were (updating the branch with the base, a rebase, an empty commit) keeps the last review when it passed with the same `fail-on`; a base change to a file the pull request also changes, and a manual re-run of the job, review again.

| Input                             | Default                                | Description                                                                         |
| --------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------- |
| `model`                           | `opus`                                 | Review model                                                                        |
| `fail-on`                         | `high`                                 | Lowest severity that fails the check: `high`, `medium`, `low` or `none`             |
| `keep-findings`                   | `true`                                 | Keep the findings in the comment until a later review finds them resolved, and give the open ones to each review; `false` rewrites the comment with each review |
| `claude-mentions`                 | `true`                                 | The comment says how to ask `@claude` for a fix; `package` passes its `claude` input |
| `fix-security` / `fix-security-on`| `false` / `high`                       | On a pull request of Claude (`claude/` branch), the comment says Claude fixes the findings at `fix-security-on` or above itself instead of asking `@claude`; `project` and `package` pass their own `fix-security` and `fix-security-on` |
| `ignored-authors`                 | `["dependabot[bot]", "renovate[bot]"]` | Authors that are not reviewed (JSON), unless someone else pushed the commits; dependencies are covered by `composer audit` and the Node audit |
| `allowed-bots`                    | `*`                                    | Bots whose pull requests are reviewed                                               |
| `max-turns` / `timeout-minutes`   | `40` / `30`                            | Limits                                                                              |
| `plugin-marketplaces` / `plugins` | same as `claude`                       | Extra Claude Code plugins                                                      |
| `extra-instructions`              | empty                                  | Extra instructions for this project (no double quotes)                              |
| `language`                        | `en`                                   | Language of what Claude writes for the team (e.g. `en`, `pt-BR`; no double quotes); the fixed texts exist in `en` and `pt-BR`, other languages get `en` |

Claude only reads the code and writes its findings to a file; the workflow publishes them as a single pull request comment, updated on every review, and fails when a finding reaches `fail-on` (a finding with an unknown severity counts as `high`).

With `keep-findings` (the default), the comment keeps every finding until a review finds it resolved. Each finding gets a number that does not change between reviews; on every review Claude also gets the open findings of the earlier ones and checks each against the current code: one it finds again stays open (marked _still present_), one it no longer finds moves to _Resolved_ with the commit that resolved it, and one it leaves out stays open, so a finding never disappears unseen. Only open findings count toward `fail-on`. A run that does not review (the workflow file changed, the review did not finish) keeps the list for the next one. When there are open findings, the comment ends with how to ask for a fix: `@claude fix the security problems` for all of them, `@claude fix finding 2` for one, or recording a false positive in `.github/security-review.md`. With `fix-security` on, a pull request of Claude says instead that Claude fixes the findings at `fix-security-on` or above itself, and asks `@claude` only for the ones below.

A pull request whose copy of the calling workflow file (`.github/workflows/datalogix.yml`) is not the same as the default branch's is not reviewed: `claude-code-action` only runs with the default branch's copy of the file, so the job skips Claude, the comment says why, and the check fails until both are the same. That is a pull request that changes the file or adds it; one that is only behind a change to it on the default branch is reviewed, as the run uses the merge commit. Move workflow changes to a pull request of their own, reviewed by a person; `claude-review` skips such pull requests too, with only a warning in its job.

Secret: `CLAUDE_CODE_OAUTH_TOKEN` (required).

## `risk-gate`

| Input                                                   | Default                                                                                                                                    | Description                                                                |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `stack`                                                 | `laravel`                                                                                                                                  | Picks the default `high-risk-paths`: Laravel's, PHP's for `php`, or JavaScript's for `js` |
| `kind`                                                  | `project`                                                                                                                                  | `package` (what `package` passes) picks the package patterns of the stack: `composer.json`, `package.json`, `bin/*`, `.github/*`, and Laravel's `src/*ServiceProvider.php`, `config/*`, `database/migrations/*`, `routes/*`, PHP's `src/*Bundle.php`, `config/*`, or JavaScript's `.npmignore`, `vite.config.*`, `tsup.config.*`, `tsdown.config.*`, `rollup.config.*`, `tsconfig*.json` |
| `high-risk-paths`                                       | Laravel: migrations, policies, middleware, `bootstrap/app.php`, auth-related config, `routes/api.php`, `composer.json`, `package.json`, `.github/*`. `js`: `middleware.*`, `proxy.*`, `server/*`, `app/api/*`, `pages/api/*` (also under `src/`), `middleware/*`, `app/middleware/*`, auth files and folders, `prisma/*`, `drizzle/*`, `migrations/*`, `nuxt.config.*`, `next.config.*`, SvelteKit's `svelte.config.*`, `src/hooks.server.*`, `src/lib/server/*` and `src/routes/api/*`, Astro's `astro.config.*` and `src/actions/*` (its endpoints are in `src/pages/api/*`, its middleware in `src/middleware.*`), React Router's and Remix's `react-router.config.*`, `remix.config.*`, `app/routes.ts`, `app/routes/api.*`, `app/routes/api/*`, `app/entry.server.*` and `app/sessions.server.*`, `package.json`, `.github/*`. `php`: `migrations/*`, `db/migrations/*`, `database/migrations/*`, Symfony's `security`, `framework`, `doctrine` and `nelmio_cors` config, `config/routes*`, `config/services.*`, `src/Security/*`, `public/index.php`, `public/.htaccess`, `.env`, `.env.prod`, `*auth*.php`, `*login*.php`, `composer.json`, `package.json`, `.github/*` | Patterns (one per line) that make a pull request high risk                 |
| `extra-high-risk-paths`                                 | empty | More patterns, added to `high-risk-paths`: a project's own sensitive paths without repeating (or dropping) the defaults |
| `warn-edited-migrations`                                | `true` | A pull request that changes, renames or removes a migration already on the base branch is high risk, with a warning annotation on the file. Migrations: Laravel `database/migrations/*`; `php` `migrations/*`, `db/migrations/*`, `database/migrations/*`; `js` `prisma/migrations/*`, `drizzle/*.sql`, `migrations/*`; packages, Laravel only. A new migration is not affected |
| `low-risk-paths`                                        | tests, Markdown, `docs/*`, `lang/*.json`, editor and git config                                                                                 | A pull request touching only these is low risk; everything else is medium (`lang/*.php` too: it is PHP the app runs) |
| `ignored-paths`                                         | lock files, `public/build/*`                                                                                                               | Make it at least medium risk, but not counted in the changed lines         |
| `high-risk-lines`                                       | `600`                                                                                                                                      | Changed lines (outside ignored and low-risk paths) that make it high risk  |
| `approvals-low` / `approvals-medium` / `approvals-high` | `0` / `1` / `1`                                                                                                                            | Human approvals required of the current changes                            |
| `count-author`                                          | `false`                                                                                                                                    | Count a human author with write access as one approval (solo maintainers)  |
| `security-approval-on`                                  | `none`                                                                                                                                     | Lowest severity of an open finding of the security review comment (`none`, `high`, `medium` or `low`) that requires an approval by someone other than the author, even with `count-author`, at any risk; the findings are those the comment keeps (`keep-findings` of `claude-security-review`) |
| `label-prefix`                                          | `risk:`                                                                                                                                    | Prefix of the risk labels                                                  |
| `language`                                              | `en`                                                                                                                                       | Language of the label descriptions: `pt-BR` for a value starting with `pt`, otherwise `en` |

Patterns use shell matching where `*` also matches `/`, so `app/Policies/*` covers subdirectories. Only the latest review of each owner, member or collaborator with write access (write, maintain or admin) counts, and only when it approves the current commit or an earlier one with the same changes (the diff against the base with its line positions, plus each file's mode, so merging or rebasing onto a newer base keeps the approval unless the base changed the pull request's files before or next to its changes; binary files are compared by content; when GitHub cannot compare them, over 300 files, a patch too large to list or a repository tree too large to read, only the current commit counts); bot reviews never count. A renamed file is classified by its old path too (moving a migration to `tests/` is high risk), and a pull request with more than 3000 changed files is high risk, because GitHub lists only the first 3000.

## `claude-fix-ci`

| Input                                | Default          | Description                                                           |
| ------------------------------------ | ---------------- | --------------------------------------------------------------------- |
| `model`                              | `sonnet`         | Model for fixes                                                       |
| `max-attempts`                       | `2`              | Automatic fix commits per pull request before asking for human review |
| `branch-prefix`                      | `claude/`        | Only pull requests from these branches are fixed                      |
| `max-turns` / `timeout-minutes`      | `60` / `45`      | Limits per fix                                                        |
| `php-version` / `node-version`       | detected         | Override the environment versions                                     |
| `extra-instructions`                 | empty            | Extra instructions for this project (no double quotes)                |
| `language`                           | `en`             | Language of what Claude writes for the team (e.g. `en`, `pt-BR`; no double quotes); the fixed texts exist in `en` and `pt-BR`, other languages get `en` |
| `allowed-tools` / `disallowed-tools` | same as `claude` | Tools Claude may or may never use                                     |
| `plugin-marketplaces` / `plugins`    | same as `claude` | Extra Claude Code plugins                                        |

Runs inside `project` after failed tests. Called from a workflow of its own on `workflow_run` instead (of the workflow that runs the tests), it reads the failed run from that event.

Secret: `CLAUDE_CODE_OAUTH_TOKEN` (required).

## `claude-fix-security`

Called by `project` and `package` unless `fix-security: false`, after the security review of every push to a pull request. On Claude's own pull requests (`claude/` branches) it reads the open findings the review comment keeps (`keep-findings`) and, when one is at `fix-on` or above, runs the stack's `fix-security` command: Claude fixes each finding with a regression test (or explains why it is a false positive), commits with the `[security-fix]` tag and pushes, and the next security review checks the findings again. After `max-attempts` fix commits it stops and comments once. A pull request someone opened by hand is never changed: ask `@claude fix the security problems` there.

| Input | Default | Description |
| --- | --- | --- |
| `fix-on` | `high` | Lowest severity of an open finding that is fixed: `high`, `medium` or `low` |
| `max-attempts` | `2` | Most `[security-fix]` commits per pull request |
| `branch-prefix` | `claude/` | Only pull requests from branches with this prefix |
| `model` | `opus` | Model for the fixes |
| `max-turns` / `timeout-minutes` | `60` / `45` | Limits |
| `allowed-tools` / `disallowed-tools` | as `claude-fix-ci` | Tools Claude may and may not use |
| `php-version` / `node-version` / `plugin-marketplaces` / `plugins` / `extra-instructions` / `language` | as `claude-fix-ci` | |

Secret: `CLAUDE_CODE_OAUTH_TOKEN` (required).

## `deploy`

Called by `project` once per environment, and for rollbacks. Reads the environment's `DEPLOY_HOOK` secret, `HEALTH_URL` variable and optional `NIGHTWATCH_TOKEN` secret.

| Input             | Default   | Description                                                                                     |
| ----------------- | --------- | ----------------------------------------------------------------------------------------------- |
| `environment`     | required  | GitHub environment to deploy                                                                    |
| `provider`        | required  | `forge`, `cloud`, `vercel` or `netlify`                                                         |
| `branch`          | empty     | Branch the environment deploys, sent to Forge with the commit; empty uses the default branch    |
| `mode`            | `deploy`  | `deploy` publishes the run's commit; `rollback` returns to the release before the live one      |
| `issue`           | `0`       | Issue that asked for the rollback; gets the result as a comment and loses the `rollback` label  |
| `rollback-label`  | `rollback`| Label removed from that issue after a rollback                                                  |
| `settle-seconds`  | `0`       | Wait after triggering the deploy before watching; `0` uses 120 on Forge and 300 on Laravel Cloud. Vercel and Netlify follow the build until it is live, for at most this (`0`: 900) |
| `watch-minutes`   | `3`       | Minutes to watch the health URL                                                                 |
| `max-failures`    | `3`       | Consecutive failed checks (every 30 seconds) that trigger the rollback                          |
| `rollback`        | `true`    | Redeploy the last good release when the checks fail                                             |
| `github-deployments` | `true` | Record the deploy in the repository's **Deployments**; `false` still uses the environment (custom deployment protection rules need the record: with them, `false` fails the job) |
| `timeout-minutes` | `60`      | Job timeout                                                                                     |
| `monitoring`      | `nightwatch` | Monitoring service named in the issue of a failed deploy, and marked with each deploy when it has deploy markers (`none`: no service) |
| `language`        | `en`      | Language of the issues and comments: `pt-BR` for a value starting with `pt`, otherwise `en`     |

An automatic rollback is watched for 3 minutes; a rollback from the `rollback` label (`project`) for 5.

## `release-pr`

Called by the `promote` job of `project` on pushes when `production-branch` and `deploy` are set (the job was `release` in v2; `release` now names the releases of a package). On the default branch, opens the release pull request to the production branch, or updates its list of pending commits; on the production branch, opens a pull request back to the default branch when the production branch has changes it lacks (hotfixes). See [Production branch](deploy.md#production-branch).

| Input               | Default  | Description                    |
| ------------------- | -------- | ------------------------------ |
| `production-branch` | required | Branch deployed to production  |
| `language`          | `en`     | Language of the pull request texts: `pt-BR` for a value starting with `pt`, otherwise `en` |

Secrets: `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY` (optional), of the GitHub App in [Organization setup, step 6](organization-setup.md#6-create-the-release-github-app). Without them the pull requests are opened with the workflow token and run no checks; the repository must have **Allow GitHub Actions to create and approve pull requests** on (setup turns it on; see [Production branch](deploy.md#production-branch)).

## `update-stacked`

Called by `project` and `package` with `update-stacked: true`, on every push to a pull request of the repository (`synchronize`). It merges the pull request's branch into each open pull request based on it, with GitHub's merges API: a regular merge commit on their branch, never a force push. That merge is a push to the pull request above, so its checks run and, in turn, the pull requests based on it are updated. A pull request from a fork is skipped.

When a merge conflicts, the pull request above gets a comment saying to merge by hand (`git merge origin/<branch>`); the comment is updated, not repeated, and says so once a later merge works. Any other failure fails the job.

| Input | Default | Description |
| --- | --- | --- |
| `language` | `en`    | Language of the comments (`en` or `pt-BR`) |

Secrets: `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY`, the [release GitHub App](organization-setup.md#6-create-the-release-github-app), required: a merge pushed with the workflow token would run no checks on the pull request above, so the job fails without them, and `check` reports it. The App has no `workflows` permission, so a change to `.github/workflows/` in the pull request below cannot be merged this way (the job fails; merge it by hand).

Only pushes are followed: when the pull request below is merged, GitHub retargets the one above to its base branch, and after a squash merge the commits it already had come again as a single commit, which may conflict; merge the base branch into it by hand then.

## `incident`

Called by `project` on `repository_dispatch` events of type `incident`, sent by the [relay](../relay).

| Input                             | Default                        | Description                                                                                   |
| --------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------- |
| `environments`                    | `["production", "staging"]`    | Monitoring environments handled (JSON)                                                        |
| `types`                           | `["exception", "performance"]` | Problem types handled (JSON)                                                                  |
| `label`                           | `incident`                     | Label of the created issues; each also gets `env:<environment>` (both created automatically)  |
| `model`                           | `opus`                         | Model for the analysis                                                                        |
| `max-turns` / `timeout-minutes`   | `40` / `30`                    | Limits                                                                                        |
| `plugin-marketplaces` / `plugins` | same as `claude`               | Extra Claude Code plugins                                                                |
| `extra-instructions`              | empty                          | Extra instructions for this project (no double quotes)                                        |
| `language`                        | `en`                           | Language of what Claude writes for the team (e.g. `en`, `pt-BR`; no double quotes); the fixed texts exist in `en` and `pt-BR`, other languages get `en` |

Secret: `CLAUDE_CODE_OAUTH_TOKEN` (required).

## Relay

| Setting            | Where                         | Description                                                                         |
| ------------------ | ----------------------------- | ----------------------------------------------------------------------------------- |
| `ALLOWED_OWNER`    | Worker variable, set by `org` | GitHub owner whose repositories may be targeted: the organization `org` ran for     |
| `GITHUB_TOKEN`     | Cloudflare secret             | Fine-grained token with Contents: read and write on the project repositories        |
| `SECRETS`          | Cloudflare KV namespace       | One entry per repository: `<provider>:<owner>/<repo>` → webhook secret; also the events delivered in the last two hours (`delivery:…`, with a TTL), not sent again |
| `relay.json`       | `workflows/relay.json` in `<owner>/.github` | Written by `org`: the worker URL (for the webhook URL), the `SECRETS` namespace id (to register and look up each repository's secret) and the owner. Read by setup and check |

Webhook URL: `https://<worker>/<provider>/<owner>/<repo>`. Supported providers: `nightwatch`.
