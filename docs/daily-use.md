# Daily use

## Working with Claude

In apps, unless their workflow file turns a layer off (`claude: false` turns off `@claude` and the labels). Packages get `@claude`, the labels, the code review, the security review and the risk gate only when they turn them on: see [Claude and the risk gate (optional)](laravel/package.md#claude-and-the-risk-gate-optional).

| You do                                                  | Claude does                                                                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open an issue with the **Tarefa para o Claude** form, or add the `claude` label | Creates a `claude/<number>-<title>-<date>` branch, implements the issue and opens a pull request                         |
| Open an issue with **Planejar com o Claude**, or add `claude-plan` | Posts an implementation plan (understanding, affected files, approach, risks, open questions, size) without changing code, then removes the label |
| Comment `@claude <request>` on an issue or pull request | Replies, or commits the change to the pull request branch                                                                                         |
| — (every pull request)                                  | Reviews the code once, when opened, reopened or ready for review, except drafts, forks, Dependabot, Renovate, pull requests labeled `no-review` and the release and sync pull requests of a [production branch](deploy.md#production-branch) |
| Comment `@claude review the changes since your last review` (any wording) on a pull request | Reviews again, as a regular `@claude` request: later pushes are not reviewed on their own, to keep the cost and the repeated comments down (the security review and the tests run on every push) |
| — (every pull request)                                  | Reviews its security and blocks it on high-severity findings                                                                                      |
| — (every pull request)                                  | Labels it `risk:low`, `risk:medium` or `risk:high` and blocks it until it has the approvals that risk requires                                    |
| — (tests fail on a `claude/*` branch)                   | Reads the log and pushes a fix, up to 2 attempts per pull request, then asks for human review                                                     |
| — (with `fix-security: true`, an open security finding on a `claude/*` branch) | Fixes it with a regression test and pushes, up to 2 attempts per pull request, then asks for human review |
| Comment `@claude fix the CI` (any wording, in any language) on a pull request whose tests failed | Reads the log of the latest failed run and pushes a fix of what the pull request caused, or explains a failure it did not cause; once per comment |

Only users with write access to the repository (write, maintain or admin) can trigger Claude, with `@claude`, a label (`claude-plan` included, also when an issue form adds it) or an assignment; for anyone else the run ends with a notice, and a `claude-plan` label they added is removed. On an issue, only the labels start Claude: mentioning `@claude` in its title or body does nothing, so an issue can talk about Claude without triggering it. `claude-plan` takes precedence over `claude`: an issue with both (or that gets `claude` while it is being planned) is only planned, and both labels are removed; add `claude` again after reading the plan to implement it. An implementation already started before `claude-plan` was added keeps running.

## A new feature, step by step

1. Open an issue with **Planejar com o Claude**. Use the plan for anything larger than a small change.
2. Read the plan, answer the open questions in the issue and adjust what you need.
3. Add the `claude` label. Claude implements it and opens a pull request.
4. The checks run. If the tests fail, Claude tries to fix them. On a pull request you opened yourself, Claude does not push to your branch on its own: comment `@claude fix the CI` to ask for a fix.
5. Low-risk pull requests can be merged as soon as the checks pass. Medium and high risk ones wait for your approval: review, ask for changes with `@claude` if needed, approve and merge.
6. The merge deploys to staging and then production. With a [production branch](deploy.md#production-branch), it deploys staging and adds the change to the release pull request; merging that pull request deploys production.

## When something goes wrong in production

| What happened | What you get | What you do |
| --- | --- | --- |
| The app goes down right after a deploy | The deploy is rolled back automatically and an issue explains what happened | Fix it: open an issue for Claude or add `claude-plan` to that one |
| Nightwatch detects an error or a slow route | An `incident` issue with Claude's diagnosis and recommendation | Add `claude` to fix it, `rollback` to go back to the previous release now, or close the issue |
| You want to undo the last deploy | — | Add `rollback` to an issue labeled `env:production` or `env:staging` (add both labels to an issue of your own) |
