# Claude's conventions and environment

## Conventions

Apps and packages run the Claude workflows by default, unless their workflow file turns them off ([Claude and the risk gate](laravel/package.md#claude-and-the-risk-gate) for packages). Claude follows the rules of the plugins every Claude workflow loads: `core` ([`plugins/core`](../plugins/core)), common to every project, and the plugin of the project's stack (`laravel`, [`plugins/laravel`](../plugins/laravel)), with its practices, tools, its `security-review` command and the stack's details (its `commands` skill) of the `plan`, `fix-ci`, `fix-security` and `incident` commands, which the workflows also install from the `ci` plugin:

- Everything Claude writes for the team (commits, pull requests, comments) is in the project's `language` input, English (`en`) by default; setup suggests the language the repository shows (a rule of its `CLAUDE.md` such as `- Issues and pull requests: English`, else its `README.md`); commits and pull request titles use Conventional Commits with English types, e.g. `feat: adiciona autenticação via OAuth`, unless the project's `CLAUDE.md` has a `- Commits: no type prefix` line, which drops the type (`Adiciona autenticação via OAuth`). The fixed texts of the workflows (deploy, incident and release issues and pull requests, security review summary, labels) exist in `pt-BR` and `en` only: any value starting with `en` gets English, any other language gets Portuguese.
- Implements only what is needed and reuses the existing architecture.
- Creates tests only if the project already has real tests beyond Laravel's scaffold.
- Runs Pint, PHPStan, the related tests and, for frontend changes, the `typecheck` and `lint` scripts, and `composer audit --locked` or the Node audit when `composer.lock` or the Node lockfile changes, before opening or updating a pull request; does not fix pre-existing failures and stops after 2 attempts on the same failure.
- Puts new user-facing behavior behind a Pennant flag in projects that use Pennant, and keeps migrations compatible with the previous release.
- Never approves pull requests, and stops after 3 rounds of requested changes.
- Pull request descriptions contain _Resumo_, _Motivação_, _Plano de Testes_ and _Observações_ (translated in another team language).

The rules live in [`plugins/core/skills/conventions/SKILL.md`](../plugins/core/skills/conventions/SKILL.md) (language, scope, validation limits, review rounds, pull request description) and [`plugins/laravel/skills/conventions/SKILL.md`](../plugins/laravel/skills/conventions/SKILL.md) (feature flags, migrations, tests, the tools of the pre-PR verification). Changing them changes Claude's behavior in every project. Project-specific context belongs in the project's own `CLAUDE.md`.

To use the same conventions in your local Claude Code:

```
/plugin marketplace add datalogix/workflows
/plugin install core@datalogix
/plugin install laravel@datalogix
```

Locally, Claude follows the same rules but does not push or open pull requests on its own: pushing the branch, opening the pull request and commenting on the issue live in [`plugins/core/skills/ci/SKILL.md`](../plugins/core/skills/ci/SKILL.md), which only the `claude` workflow loads. The `ci:fix-ci` command (`ci` plugin, which the workflows install and the commands above do not) does commit and push, because it is meant for the `claude-fix-ci` workflow and for `@claude` asked to fix the CI of a pull request; run it locally only if that is what you want.

## Environment

`claude` and `claude-fix-ci` prepare a JavaScript project (`stack: js`) with the [`setup-js`](../.github/actions/setup-js/action.yml) action: Node from `.nvmrc` or `.node-version` (the current LTS otherwise) and the dependencies, installed with pnpm, yarn or npm according to the lockfile. A Laravel project, and `laravel-app-tests`, use the [`setup-laravel`](../.github/actions/setup-laravel/action.yml) action:

| Step          | Details                                                                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PHP           | Version from `.php-version`, then `composer.lock` / `composer.json` (`config.platform.php`), otherwise the **latest** release. Extensions are detected from the `ext-*` requirements in `composer.json` and `composer.lock`. |
| Composer      | `composer install` with a cached download directory. Private packages are not supported (no Composer credentials).                                                                                                           |
| Node          | Version from `.nvmrc` or `.node-version`, otherwise the current LTS. Installs with pnpm, yarn or npm according to the lockfile (Corepack is installed when the Node version no longer ships it).                             |
| `.env`        | Copied from `.env.example`, forced to SQLite (`database/database.sqlite`, even with the `database` input of the tests), with a generated `APP_KEY`.                                                                                                                       |
| Database      | `php artisan migrate`; a failure only produces a warning (for example, MySQL-specific migrations). A Symfony app (`stack: php`) migrates the test database of `.env.test` with Doctrine instead, and Claude runs with `APP_ENV=test`: see [PHP app tests](php/app-tests.md#preparing-the-app).                                                                                                                           |
| Frontend      | `build` script from `package.json`, so views using `@vite` render in tests; a failure only produces a warning.                                                                                                               |
| Laravel Boost | When `laravel/boost` is installed, Claude gets its MCP server (documentation search, database queries, Artisan, logs).                                                                                                       |

## Models and usage

| Workflow                              | Default model                                 |
| ------------------------------------- | --------------------------------------------- |
| `claude` (implementation and replies) | `opus`                                        |
| `claude` (plans)                      | `best`: Fable where available, otherwise Opus |
| `claude-review`                       | `opus`                                        |
| `claude-security-review`              | `opus`                                        |
| `incident`                            | `opus`                                        |
| `claude-fix-ci`                       | `sonnet`                                      |
| `claude-fix-security`                 | `opus` (`model`)                              |

Models are aliases, so they follow new releases automatically. Every repository shares the usage limits of the account that owns `CLAUDE_CODE_OAUTH_TOKEN`, including that account's own Claude Code usage. If the limit gets tight, reduce in this order: `model: sonnet` (replies, implementation, reviews and incident analysis), then `plan-model: opus`, then fewer incident types (`incident-types: '["exception"]'`).
