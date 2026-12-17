# Adding a Laravel package

Packages call `package`, their single entry point, like `project` for apps. Today it runs `laravel-package-tests`: the test suite across a matrix of PHP versions, Laravel versions and dependency stability (`prefer-lowest` / `prefer-stable`), with coverage uploaded to Codecov, the lint checks, and the `typecheck`, `lint` and `test` scripts of `package.json` once. New layers are added to `package`, so packages get them without changing their workflow file.

## Setup

After the [organization setup](../organization-setup.md), from the package folder:

```bash
npx --allow-git=root github:datalogix/workflows#v3 setup
```

It detects a Laravel package (no `artisan`, and a `composer.json` that requires `laravel/framework`, `illuminate/*` or `orchestra/testbench` or has `extra.laravel`) and asks you to confirm (`--kind package` answers it; `--yes` takes what it detected; a `composer.json` without Laravel is a [PHP package](../php/package.md)). When `.github/workflows/datalogix.yml` already calls the app workflow, setup refuses to set the folder up as a package: remove the file first. Then it asks for the lint checks and the test suite (as for an app, starting from what `composer.json` requires: see [Lint and test suite](app-tests.md#lint-and-test-suite); the suggested test command is `vendor/bin/pest` or `vendor/bin/phpunit` when `composer test` also lints), the databases the tests run on (`database`, SQLite only by default, `--database sqlite,mysql,postgres`: see [Databases](package-tests.md#databases)), whether the tests run the `typecheck`, `lint` and `test` scripts of `package.json` (`js`, asked when it has one of them) and, when they do, the typecheck (`typecheck`) and the `test` script (`js-tests`), each asked when it exists, the Codecov token (only when the package uploads coverage, so not with `tests: false`, `coverage: false` or the test suite off, and cannot read a `CODECOV_TOKEN` secret; empty skips coverage uploads), whether you work alone on the package and, with a team, who must approve changes to `.github/`, and:

- writes `.github/workflows/datalogix.yml` from [`examples/package.yml`](../../examples/package.yml), with the default branch in the `push` trigger, the lint and test inputs of the answers and the other `with:` inputs of the existing file kept;
- with a team (or with `--code-owners`), writes the `/.github/` line of `.github/CODEOWNERS`;
- stores the Codecov token.

It ends with the commit to make and, without a ruleset, the `protect` command to run after the first pull request (or to run again when the ruleset no longer matches what check expects, such as the solo answer).

### By hand

1. Add the `CODECOV_TOKEN` secret if you want coverage reports. Packages are public, so an organization secret works even on GitHub Free.
2. Copy [`examples/package.yml`](../../examples/package.yml) to `.github/workflows/datalogix.yml`; without a Claude layer on, leave out the `issues`, `issue_comment`, `pull_request_review_comment` and `pull_request_review` events, as setup does:

   ```yaml
   name: datalogix

   # The only workflow file a package needs, as .github/workflows/datalogix.yml. Every event below is handled by
   # datalogix/workflows; jobs that do not apply to an event are skipped. Setup writes only the events of the layers that
   # are on: issues, issue_comment and pull_request_review_comment for claude, pull_request_review for claude and the risk
   # gate.
   on:
     # ready_for_review: a draft is reviewed (and, with drafts: false, tested) once it is marked ready
     pull_request:
       types: [opened, synchronize, reopened, ready_for_review]
     push:
       branches: [main]
     # Required when the repository uses a merge queue
     merge_group:
     workflow_dispatch:

   # GitHub checks the permissions of every job of package.yml, even of a layer that is off; each job asks only for its
   # own, and the tests keep contents: read
   permissions:
     contents: write
     pull-requests: write
     issues: write
     actions: read
     id-token: write

   jobs:
     pipeline:
       uses: datalogix/workflows/.github/workflows/package.yml@v3
       # CODECOV_TOKEN (coverage), CLAUDE_CODE_OAUTH_TOKEN (Claude layers), RELEASE_APP_CLIENT_ID and
       # RELEASE_APP_PRIVATE_KEY (releases) and, for js, NPM_TOKEN when npm's trusted publishing is not set up
       secrets: inherit
       # All inputs are optional:
       # with:
       #   laravel: '["^11.0", "^12.0", "^13.0"]'
       #   php: '["8.3", "8.4", "8.5", "8.6"]'
       #   database: '["sqlite", "mysql", "postgres"]'   # laravel: the tests once per database, each server as a service
       #   pint: false
       #   min-coverage: 90   # 100 by default; 0 turns the coverage check off
       #   api-check: true    # fail on pull requests that break the public API (js: check what is published)
       #   variants: '[{"name": "octane", "require": "laravel/octane"}]'   # laravel and php: the tests again with optional packages
       #   claude: false           # no @claude, no claude or claude-plan labels and no fixes of Claude's failed tests
       #   review: false           # no Claude code review
       #   security-review: false  # no security review, nor its required check pipeline / security / security
       #   risk-gate: true         # approvals by risk, with the required check pipeline / gate / gate
       #   count-author: true      # with the risk gate: the author counts as one approval (solo maintainer)
       #   release: true           # release pull request, tag, GitHub release and npm
       #   allowed-bots: my-app[bot]   # a GitHub App that labels issues claude may start Claude
       #   language: pt-BR         # what is written for the team; en by default
   ```

3. After the first pull request shows its checks, protect the default branch from the package folder:

   ```bash
   npx --allow-git=root github:datalogix/workflows#v3 protect
   ```

   It stops when the workflow file is missing or does not call `package.yml` at `v3` or one of its tags (`v3.1.0`), even with `--yes` (a v2 file calls `package.yml@v2`, a v1 file `laravel-tests.yml@v1`: run setup first). A file that calls a branch or a commit (to test a change) gets a warning, and `protect` asks before going on (`--yes` goes on). It requires pull requests and the `pipeline / tests / tests` check, and asks whether you work alone on the package (`--solo` / `--no-solo` answers it): with a team, changes to `.github/` also need the approval of its code owners (`.github/CODEOWNERS`).

To see what is missing, run `npx --allow-git=root github:datalogix/workflows#v3 check` from the package folder. In a package (its workflow file calls `package.yml`, or the folder looks like a Laravel package) it checks only the workflow file, the ruleset (as for an app: see [Checking the app](app.md#checking-the-app)), the Codecov token (unless `tests: false` or `coverage: false`) and the code owners of `.github/`.

## Claude and the risk gate

Packages run three Claude layers, on by default as in apps (an input of the pipeline job set to `false` turns each off), and the risk gate, off by default as in apps (`risk-gate: true` turns it on; see [`package`](../reference.md#package)):

- `claude`: Claude answers `@claude` on issues and pull requests, implements issues labeled `claude` and plans those labeled `claude-plan` (as in an app: see [Daily use](../daily-use.md#working-with-claude)), and, unless `fix-ci: false`, fixes the tests of its own pull requests (`claude/` branches), like Fix CI in an app. It gets one PHP or Node version, not the matrix, so a failure only on the lowest dependencies or an older version is harder for it to reproduce.
- `review`: Claude reviews each pull request once (opened, reopened or ready for review); the `no-review` label skips it.
- `security-review`: Claude reviews the security of every push, and a finding of `security-fail-on` (`high` by default) or higher fails the required check `pipeline / security / security`.
- `risk-gate`: labels each pull request `risk:low`, `risk:medium` or `risk:high` and requires `approvals-medium` and `approvals-high` human approvals (1 each by default) of its current changes, with the required check `pipeline / gate / gate`. It uses no Claude. High risk is what changes for the apps that install the next version: `composer.json` and `package.json`, service providers, `config/*`, `database/migrations/*` and `routes/*` (what the package registers or publishes in the app), `bin/*` and `.github/*`; tests and docs are low risk, the rest medium (see [`risk-gate`](../reference.md#risk-gate)). A solo maintainer cannot approve their own pull requests: setup writes `count-author: true`, so their own count as one approval.

Claude, in the code review, `@claude` and Fix CI, is told that the package's public API (public classes, methods, functions, config keys and exports) is used by apps it cannot see: it reports, or avoids, changes that break it unless a major version is asked for. No path of the risk gate sees such a change; to fail the tests on it, turn on [`api-check`](package-tests.md#public-api).

Setup asks which layers to keep, all checked but the risk gate (`--layers claude,review,security-review,risk-gate,fix-ci,fix-security`, or `none`; Fix CI and Fix security only run with `claude`, and Fix security also needs the security review: setup warns without it). It writes the Claude layers that are off as `false` inputs of the pipeline job, the risk gate as `risk-gate: true` when it is on, and only the events of the layers that are on. With a Claude layer, it also asks for the team language and the Claude token when the repository cannot read the organization's, and creates the labels they use. `check` then reports the labels, the token and the Claude GitHub App, an error when a layer is on but the workflow file lacks its events, or when it lacks the permissions of `package`, and a warning when the code review is on but `pull_request` lacks `ready_for_review`, without which a pull request opened as a draft is never reviewed; `protect` requires `pipeline / security / security` and `pipeline / gate / gate` when their layers are on.

Things to know before keeping them on in a public package:

- **Forks.** Most outside pull requests come from forks, which get no secrets and a read-only token, whatever permissions the workflow file grants: the code review and the security review skip them, and the security check passes without a review. Read those pull requests with security in mind before merging.
- **Issues from anyone.** Anybody can open an issue in a public repository. Adding `claude` or `claude-plan`, or mentioning `@claude`, runs Claude with write access on that text: read the issue first (only users with write access can trigger Claude).
- **Usage.** Each layer uses the Claude token's usage limits, shared by every project; `model` (`opus` by default) and `fix-ci-model` (`sonnet`) change the models.
- **Workflow files of v2.** A v2 file calls `package-claude.yml` and `package-release.yml` from `claude` and `release` jobs of its own. Run setup from the package to move to v3: it moves their inputs into the pipeline job, drops those jobs and grants the permissions of `package`; the layers that were off in v2 are written `false`, so moving turns nothing on. Then run `protect`, since the checks are now `pipeline / ...`.
- **In parallel with the tests.** The code review, the security review and the risk gate start with the tests; Fix CI waits for their result.

## Releases (optional)

With releases on (setup asks; `--release`), every push to the default branch keeps a release pull request with the next version, from the Conventional Commits since the last tag, and its changelog; merging it tags the version and creates the GitHub release, which Packagist reads. It needs the release GitHub App with Contents: read and write. See [Package releases](../releases.md).

Private Composer packages are not supported: the workflow passes no Composer credentials (`COMPOSER_AUTH`).

What the tests run and how to change the matrix: [Laravel package tests](package-tests.md).
