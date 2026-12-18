# Writing tasks

A task is the unit of evaluation: a repository state, a prompt, and executable checks that decide whether an agent solved it. Good tasks are small, unambiguous, deterministic and hard to game. This guide covers how EvalForge executes tasks and how to design ones whose numbers you can trust.

## Anatomy of a task

```yaml
id: fix-slugify
name: slugify without leading or trailing dashes
description: >-
  A small helper module produces slugs with leftover dashes at both ends.
repo: app
prompt: |
  The repository in app/ is a small Node.js package. Its test suite is failing
  because slugify() in src/text.js leaves leading and trailing dashes...
setup:
  - npm ci --ignore-scripts
checks:
  - name: tests
    command: npm test
  - name: typecheck
    command: npm run typecheck
    timeoutSec: 90
timeoutSec: 120
tags: [sample, bugfix, javascript]
goldenPatch: fix-slugify.patch
protect:
  - test
```

Task files live directly inside `tasksDir` (`tasks/` by default) with a `.yaml`, `.yml` or `.json` extension. EvalForge loads all of them on every command; invalid YAML, schema errors and duplicate ids are reported with the offending file name:

```text
Invalid task broken.yaml: checks: Too small: expected array to have >=1 items
Duplicate task id "fix-slugify" (check fix-slugify.yaml).
```

### Field reference

| Field | Required | Default | Description |
| --- | --- | --- | --- |
| `id` | yes | — | Matches `^[a-z0-9][a-z0-9_-]*$`. Unique in the project. Used by `-t/--task`. |
| `name` | yes | — | Short title shown in console output, reports and runs. |
| `description` | no | `""` | Extra context for humans; not sent to the agent. |
| `repo` | no | `.` | Directory copied into the sandbox, relative to the project root (the folder with the config file). |
| `prompt` | yes | — | Sent verbatim to the agent. |
| `setup` | no | `[]` | Shell commands run sequentially in the sandbox before the agent. |
| `checks` | yes | — | Non-empty list of checks; all must exit 0. |
| `checks[].name` | yes | — | Label used in console, run JSON and report. |
| `checks[].command` | yes | — | Shell command run from the sandbox root. |
| `checks[].timeoutSec` | no | `defaults.timeoutSec` | Per-check timeout. |
| `timeoutSec` | no | — | Agent timeout for this task. |
| `tags` | no | `[]` | Free-form labels for `--tag` filtering. |
| `goldenPatch` | no | — | Patch applied by the `oracle` adapter; path relative to the task file. |
| `protect` | no | `[]` | Pathspecs restored to the baseline before checks and diff. |

## Lifecycle of a task inside a trial

1. **Copy.** `repo` is copied to a temporary directory, skipping `.git`, `.evalforge`, `node_modules`, the project's `tasksDir`/`runsDir`, `sandbox.exclude` entries inside the repo, and secret `.env*` files. If the repo has a `node_modules` and `sandbox.linkNodeModules` is true, it is symlinked into the copy.
2. **Baseline.** A fresh git repository is created in the copy and the whole tree is committed (`evalforge baseline`). This baseline commit is the reference for `protect` and the diff.
3. **Setup.** Each `setup` command runs through the system shell. If any command exits non-zero or times out (`defaults.setupTimeoutSec`, 300 s by default), the trial fails immediately with `Setup command failed (...)`, no agent is invoked, no checks run, and `diff` is `null`. When all setup commands succeed, a new baseline commit is created so files produced by setup are not counted as the agent's diff.
4. **Agent.** The adapter receives `{ prompt, taskId, taskName, workdir, goldenPatchPath, timeoutMs, trial }` and runs inside the sandbox.
5. **Protect.** Each `protect` pathspec is restored to the baseline commit. Details below.
6. **Checks.** Each check runs sequentially, from the sandbox root, via the shell. Checks run even if a previous check failed. A check passes when it exits with code 0 and doesn't time out; its stdout + stderr are stored (truncated to `defaults.maxOutputChars`, 20,000 characters by default with a head/tail split).
7. **Diff.** The sandbox worktree is staged with `git add -A` and `git diff --cached --numstat <baseline>` computes changed files, insertions, deletions and binary markers. New files created by the agent are included; files ignored by `.gitignore` (such as `node_modules`) are not.
8. **Cleanup.** Unless `--keep-sandboxes` is passed, the temporary directory is removed.

## Protecting the grader

An agent that can edit the tests can pass without fixing anything. `protect` closes that door:

```yaml
protect:
  - test
  - "src/**/*.test.ts"
  - packages/api/src/__snapshots__
```

Before checks and before the diff, EvalForge restores every protected path from the **baseline commit SHA**:

1. `git reset -q <baselineSha> -- <path>` makes the index match the baseline for that path, so files the agent created and committed under it become untracked.
2. `git checkout -- <path>` restores tracked files in the working tree from the index (recreating deleted files, reverting edits).
3. `git clean -fdxq -- <path>` deletes files inside the path that are not in the baseline, including ignored ones.

Because every step targets the baseline commit rather than `HEAD`, an agent that stages and commits its tampering gains nothing. The diff is measured against the baseline too, so tampering doesn't even show up as "work".

Pathspec rules (validated when the task loads):

- Relative only; no absolute paths, no drive letters, no `..`, no `.git` segments.
- No leading `*` or `**` (that would protect — or wipe — the whole repository) and no pathspec magic starting with `:` (like `:(exclude)`).
- Globs inside a path are fine: `src/**/*.test.ts`, `*.spec.js`.
- A literal directory name protects everything under it.
- A pathspec that matches nothing in the baseline and has no new files to remove is tolerated (useful for optional paths), but if a git command fails for another reason the trial fails with `Could not restore protected paths (...)`.

> Protected files are restored **after** the agent finishes, not hidden from it. The agent can still read tests (usually desirable — tests are the spec) and its transcript shows what it attempted. If a task's fairness depends on tests being hidden, that's a job for a separate held-out check, not `protect`.

> `git clean -fdx` inside a protected path also removes ignored files there. Avoid protecting directories where the build writes required artifacts that the checks need without regenerating them, or run that build in `setup` outside protected paths.

## Checks that mean something

A check is any command whose exit code can be trusted:

```yaml
checks:
  - name: unit tests
    command: npm test
  - name: typecheck
    command: npx tsc --noEmit
  - name: lint
    command: npm run lint -- --max-warnings=0
  - name: hidden tests
    command: node --test tests-hidden/
```

Guidelines:

- **Run the project's real verification.** Unit tests plus typecheck catch different failure modes; both are cheap.
- **No interactive or watch modes.** CI flags only (`pytest -q`, `vitest run`, `cargo test`, `go test ./...`). The sandbox has no TTY and stdin is ignored.
- **Use exit codes as the verdict.** Don't post-process output in shell pipelines that mask failures (`cmd | tail` succeeds even when `cmd` fails). If you need a wrapper, write a small script in the repo and call it.
- **Prefer per-check timeouts over one huge timeout.** A hanging test fails only its own check and still leaves output for the other checks.
- **Cross-platform shells.** Checks run through `cmd.exe` on Windows and `/bin/sh` elsewhere. If the benchmark must run on both, prefer commands that work in both (`npm test`, `node script.js`) or ship platform wrappers.
- **Remember the network.** Setup and checks share the host's network. If installs aren't possible in your environment, vendor dependencies in the repo or rely on the symlinked `node_modules` (`sandbox.linkNodeModules: true`).

## Proving a task with oracle and noop

Every task should be validated with two built-in agents before any model sees it:

```bash
evalforge run -a oracle -a noop
```

- `oracle` applies `goldenPatch` with `git apply --whitespace=nowarn --ignore-whitespace` and then runs checks. It **must** pass. If it fails, the prompt is unsolvable from the provided state, the patch is stale, or a check is broken.
- `noop` touches nothing. It **must** fail at least one check. If it passes, the checks don't detect the bug (often because tests are missing, too weak, or ignored).

Generate the golden patch from a working fix:

```bash
cd app                       # the task repo
git diff > ../tasks/fix-slugify.patch
```

Keep the patch minimal and in the same baseline as the task's `repo` (apply it manually with `git apply --check` if unsure). When a task spans several repositories or paths, put each one in its own task.

## Trials and reliability

A single pass can be luck. Use `-n` to repeat each task:

```bash
evalforge run -a my-agent -a oracle -n 5 -j 4
```

- All trials of a task start from the same baseline; nothing is shared between them.
- **pass@k** answers "what is the chance at least one of k attempts succeeds?" using `1 - C(n-c, k) / C(n, k)` per task, averaged over tasks. `pass@1` equals the ordinary pass rate.
- Compare agents with the same `-n`, the same task set and the same timeout. Record the full run JSON or HTML report as evidence.

## Tags and selection

Tags are free-form. A run with several `--tag` flags selects tasks that have **any** of them; combining `--tag` with `-t` selects tasks matching both filters. Common conventions:

```yaml
tags: [bugfix, javascript, small]          # scope + language + size
```

```bash
evalforge run --tag bugfix --tag python -a my-agent
evalforge run -t fix-slugify -n 10 -a my-agent
```

## Anti-patterns

| Smell | Why it hurts | Fix |
| --- | --- | --- |
| Prompt describes the exact patch | Measures instruction following, not coding | Describe symptoms, constraints and acceptance criteria |
| Task passes with `noop` | Checks are too weak or don't run | Add or fix checks; verify `noop` fails |
| `oracle` fails on a clean checkout | Task is unsolvable or patch is stale | Regenerate the patch from the same baseline |
| Tests editable by the agent | Agent can "solve" by weakening assertions | Add test directories to `protect` |
| Checks depend on files outside `repo` | Sandbox isolation hides them | Copy fixtures inside `repo` (or generate them in `setup`) |
| Hidden timing or network assumptions | Flaky results and noisy comparisons | Pin versions, avoid live network, give checks explicit `timeoutSec` |
| A single trial for a stochastic agent | pass@1 noise misleads | Use `-n 3` or more for final numbers |
| Protecting a directory full of build artifacts | `git clean -fdx` removes ignored outputs | Protect only grader-relevant paths; build elsewhere or in `setup` |

## Checklist

- [ ] `evalforge validate` reports no problems.
- [ ] `oracle` passes every trial.
- [ ] `noop` fails at least one check in every trial.
- [ ] Test files and fixtures that determine the grade are listed in `protect`.
- [ ] The prompt is self-contained: everything the agent needs is in the prompt or the repo, and it doesn't reveal the solution.
- [ ] Checks are deterministic, non-interactive and reasonably fast.
- [ ] The task passes `evalforge run -a oracle -a noop -n 3` consistently.
