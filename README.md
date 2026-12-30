<div align="center">

# EvalForge

**REPRODUCIBLE EVALUATION FOR CODING AGENTS**

**English** · [Español](https://github.com/Bytech-Technology/evalforge/blob/main/README.es.md)

<p>
  <a href="https://github.com/Bytech-Technology/evalforge/actions/workflows/ci.yml"><img src="https://github.com/Bytech-Technology/evalforge/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/evalforge-cli"><img src="https://img.shields.io/npm/v/evalforge-cli.svg" alt="npm"></a>
  <a href="https://github.com/Bytech-Technology/evalforge/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.12-339933?logo=node.js&logoColor=white" alt="Node.js >= 22.12"></a>
</p>

**A local benchmark harness for coding agents.**

Define reproducible tasks against real repositories, run any agent against them in isolated sandboxes, grade the result with executable checks, and turn every trial into evidence: pass/fail, checks, full diff, transcript, tokens, latency and cost — in your terminal and in a self-contained HTML report.

EvalForge is agent-agnostic and runs entirely on your machine. It ships with built-in adapters for **OpenAI-compatible APIs** (OpenAI, OpenRouter, Ollama, vLLM, …), **any CLI coding agent** (OpenCode, Claude Code, Codex, Aider, your own script) and two reference agents — `oracle` and `noop` — that verify your benchmark is solvable and discriminating before you spend a single token. It is published on npm as [`evalforge-cli`](https://www.npmjs.com/package/evalforge-cli) — get started with one command, no install required.

</div>

```bash
# 1. Scaffold a runnable sample project in ./my-benchmark (a tiny buggy Node.js package + one task)
npx evalforge-cli init my-benchmark
cd my-benchmark

# 2. Inspect the configuration, tasks and repositories
npx evalforge-cli validate

# 3. Run every configured agent on every task
npx evalforge-cli run

# 4. Open the report of the latest saved run
npx evalforge-cli report --open
```

Prefer the current directory? `npx evalforge-cli init` (without a directory argument) scaffolds into `.`.

---

## Table of contents

<details>
<summary>Explore the documentation</summary>

- [Why EvalForge](#why-evalforge)
- [Quick start](#quick-start)
- [Real-world example](#real-world-example)
- [How a trial runs](#how-a-trial-runs)
- [Scoring](#scoring)
- [Configuration](#configuration)
- [Tasks](#tasks)
- [Agents](#agents)
- [CLI reference](#cli-reference)
- [Reports and saved runs](#reports-and-saved-runs)
- [Long runs: batches, resume and quota](#long-runs-batches-resume-and-quota)
- [Comparing runs and CI gates](#comparing-runs-and-ci-gates)
- [Security and isolation model](#security-and-isolation-model)
- [Programmatic API](#programmatic-api)
- [Development](#development)
- [Limitations and roadmap](#limitations-and-roadmap)
- [License](#license)

</details>

---

## Why EvalForge

Vendor benchmarks tell you how a model scored on someone else's tasks. They don't tell you whether an agent can fix *your* bug in *your* repository, at what cost, and with what reliability. EvalForge is a small, focused tool for answering that with numbers you can defend:

| You want to know | EvalForge gives you |
| --- | --- |
| Does the agent actually solve the task? | Executable checks (`npm test`, `pytest`, `cargo test`, lint, typecheck…) run against the agent's final workspace. Each check has its own exit code, timeout and output. |
| Could it have passed by cheating? | **Protected paths** (`protect:`) are restored from the baseline *before* checks run and *before* the diff is computed. Editing, deleting or adding tests cannot buy a pass — and the diff shows only the work that survived. |
| Is it reliable or just lucky? | Run `-n 5` trials per task and compare **pass@1 … pass@k** using the unbiased estimator, not a single lucky sample. |
| Is the benchmark itself any good? | `oracle` applies the task's golden patch (must pass); `noop` does nothing (must fail). If those two don't disagree, the task is broken, not the agent. |
| What did it cost? | Token usage and cost (reported or estimated) per trial and per agent with cost coverage, aggregated in the summary, console table and report. Unknown cost is `—`, never `$0`. |
| Can I see *why* it failed? | Every trial stores per-check output, failure reason, final diff stats and the agent transcript. The HTML report is a single file with no CDN, no external assets and everything escaped. |

Design principles:

- **Local-first.** No account, no telemetry, no server. Runs are plain JSON on disk.
- **Reproducible.** Each trial starts from a fresh copy of the repository with a fresh git baseline.
- **Agent-agnostic.** If it has an HTTP API or a command line, it can be evaluated.
- **Honest.** A trial only passes when the agent completed, protected paths were restored, and every check exited 0.

---

## Quick start

EvalForge is published on npm as [`evalforge-cli`](https://www.npmjs.com/package/evalforge-cli); `npx` runs it without a global install. Requirements: **Node.js 22.12 or newer** (22 or 24 LTS) and **git** available on `PATH`.

```bash
# 1. Scaffold a runnable sample project in ./my-benchmark (a tiny buggy Node.js package + one task)
npx evalforge-cli init my-benchmark
cd my-benchmark

# 2. Inspect the configuration, tasks and repositories
npx evalforge-cli validate

# 3. Run every configured agent on every task
npx evalforge-cli run

# 4. Open the report of the latest saved run
npx evalforge-cli report --open
```

Prefer the current directory? `npx evalforge-cli init` (without a directory argument) scaffolds into `.`.

Or install it globally:

```bash
npm install -g evalforge-cli
evalforge init my-benchmark
cd my-benchmark
evalforge validate
evalforge run
```

The generated project needs no API keys. `evalforge run` executes the sample task with two built-in agents:

```text
EvalForge run 20261218-012355-c25f
2 trials · 2 agents · 1 task · 1 trial per task

PASS oracle · fix-slugify t1 · 4.2s (agent 2ms) · +2 -1
FAIL noop · fix-slugify t1 · 3.9s (agent 0ms) · +0 -0
     reason: check "tests" failed

Summary · 1/2 trials passed (50.0%) in 4.3s · cost — (0/2)
Agent   Pass rate  Passed  Avg agent / total  Tokens in / out     Cost  Errors
------  ---------  ------  -----------------  ---------------  -------  ------
oracle     100.0%     1/1       2ms / 4.2s                -  — (0/1)       0
noop         0.0%     0/1       0ms / 3.9s                -  — (0/1)       0

Saved run 20261218-012355-c25f to .evalforge\runs\20261218-012355-c25f
HTML report: .evalforge\runs\20261218-012355-c25f\report.html
```

`oracle` passed because the task's golden patch fixes the bug. `noop` failed because the checks catch an untouched repository. With `-n 3` the console output also includes a **pass@k** section.

Now add a real agent to `evalforge.config.yaml` (see [Agents](#agents)) and run:

```bash
evalforge run -a my-agent -t fix-slugify -n 3
```

---

## Real-world example

[`examples/real-world/`](https://github.com/Bytech-Technology/evalforge/tree/main/examples/real-world) is a three-task suite built from the **committed public state** of two real projects: a static site build ([ML_website](https://github.com/Bytech-Technology/ML_website)) and an Express + EJS app ([toolBox](https://github.com/Bytech-Technology/toolBox)). The tasks cover config validation and unresolved build tokens, accent-insensitive search in a real browser UI (rendered EJS + jsdom), and Express route resolution. Each task has a golden patch, protected checks and behavioral assertions.

The dataset has its own repository: [`Bytech-Technology/evalforge-benchmarks`](https://github.com/Bytech-Technology/evalforge-benchmarks) is the canonical home of the growing benchmark dataset (seed `v0.1.0` with these three tasks, target 30 tasks). `examples/real-world/` stays as the self-contained three-task demo shipped with the harness.

The recorded v0.2.0 run on 2026-12-18 (1 trial per task, 300s timeout) against two free OpenCode models:

| Agent | Passed | Avg trial time | Avg agent time | Evidence |
| --- | --- | --- | --- | --- |
| `oracle` | 3/3 | 32.5s | 239ms | Golden patches apply; every check passes. |
| `noop` | 0/3 | 32.3s | 0ms | Untouched repositories fail every check. |
| `opencode-deepseek` | 3/3 | 1m 38s | 1m 12s | Smaller, in-scope diffs; fastest real agent. |
| `opencode-big-pickle` | 3/3 | 2m 24s | 1m 58s | Correct fixes, 42–52s slower per task at 300s. |

Both agents solved all three tasks at 300s. In an earlier run with 120s/180s limits, the slower agent timed out on both larger tasks while the faster one passed — the reports record both outcomes. Full per-task numbers, phase timings, diffs, check output and the exact commands are in [`examples/real-world/RESULTS.md`](https://github.com/Bytech-Technology/evalforge/blob/main/examples/real-world/RESULTS.md).

---

## How a trial runs

Every `agent × task × trial` combination is an independent trial:

1. **Sandbox.** The task's `repo` directory is copied to a fresh temporary directory. `.git`, `.evalforge`, `node_modules`, the project's `tasksDir`/`runsDir`, any `sandbox.exclude` paths and secret `.env*` files are never copied. An existing `node_modules` is symlinked (not copied) into the sandbox when `sandbox.linkNodeModules` is enabled.
2. **Git baseline.** A brand-new git repository is initialized inside the sandbox and the copied tree is committed as the baseline. Your real repository is never touched.
3. **Setup (optional).** Each command in the task's `setup` list runs in the sandbox. If one fails or times out, the trial fails immediately without invoking the agent. When setup succeeds, the resulting state becomes the new baseline, so generated files don't pollute the diff.
4. **Agent.** The configured adapter runs with the task prompt, inside the sandbox, bounded by a timeout (process-tree kill on expiry). Adapters return a status (`completed`, `error`, `timeout`) and a transcript.
5. **Protect.** Every path listed in `protect` is restored to the baseline: the index is reset to the baseline for those paths, the worktree is checked out from it, and untracked/ignored files inside them are removed. This also defeats an agent that commits its changes: the restore is anchored to the baseline commit SHA, not `HEAD`.
6. **Diff.** The sandbox is staged (`git add -A`, so `.gitignore` rules still apply) and diffed against the baseline commit. The result records changed files, insertions, deletions, binary files and a unified patch per file (truncated to 24 KiB / 400 lines per file). The diff is measured **before** checks run, so artifacts generated by checks (`dist/`, `coverage/`, logs) never leak into the agent's diff.
7. **Checks.** Each check command runs sequentially in the sandbox root through the system shell (`cmd.exe` on Windows, `/bin/sh` elsewhere) with its own timeout. Checks run one after another even if an earlier one fails, so the report shows the complete picture. Checks run *after* `protect` and `diff`.
8. **Grade, record, clean up.** The trial passes or fails, the sandbox is deleted (unless `--keep-sandboxes` is used), and the result is reported through the progress events. Every trial also records per-phase timings (`timings`: `sandboxMs`, `setupMs`, `agentMs`, `protectMs`, `diffMs`, `checksMs`) so agent latency stays separated from harness overhead.

While a run is in progress, a TTY gets a redrawn live line with the running trials and their current phase; in pipes and CI EvalForge prints one `START` line per trial instead. Use `--quiet` to hide live progress while keeping trial results and the summary.

Trials run in a bounded worker pool (`-j/--concurrency`, default 2), so slow agents don't block the whole run.

---

## Scoring

A trial **passes** if and only if all three conditions hold:

1. The agent finished with status `completed` (not `error`, not `timeout`).
2. All `protect` paths were restored successfully (if `protect` is configured).
3. Every check exited with code `0` and did not time out.

Checks that fail after a completed agent are *task failures*, not agent errors. In the summary, `errors` counts only trials where the agent errored/timed out or the harness failed before/around the agent (for example a failed `setup` command).

### pass@k

With `-n N` trials per task, EvalForge reports an unbiased estimate per agent, averaged over all tasks that have at least `k` trials:

```
pass@k = 1 - C(n - c, k) / C(n, k)
```

where `n` is the number of trials for a task and `c` is how many of them passed. For example, 2 passes out of 3 trials gives `pass@1 = 66.7%` and `pass@2 = 100.0%` (with three trials, at least two must be sampled). Values are rounded to four decimals in the JSON summary. With one trial per task, only `pass@1` exists and the pass@k panel is omitted.

Percentages shown as *pass rate* are simply `passed / trials`.

---

## Configuration

EvalForge looks for `evalforge.config.yaml`, `evalforge.config.yml` or `evalforge.config.json` in the current directory (in that order of priority), or takes `-c/--config <path>`. Tasks are defined separately in `tasksDir` and referenced by id.

```yaml
version: 1

tasksDir: tasks                  # default: tasks
runsDir: .evalforge/runs         # default: .evalforge/runs

defaults:
  trials: 1                      # 1..50, default 1
  concurrency: 2                 # 1..32, default 2
  timeoutSec: 300                # agent timeout, default 300
  setupTimeoutSec: 300           # per setup command, default 300
  maxOutputChars: 20000          # transcript / check output cap, 500..500000

sandbox:
  linkNodeModules: true          # symlink the repo's node_modules into the sandbox
  exclude:                       # extra paths (relative to the project root) never copied
    - fixtures/large-cache

agents:
  oracle:
    adapter: oracle
  noop:
    adapter: noop
  my-agent:
    adapter: openai
    model: gpt-4.1-mini
    quota:                       # optional, every adapter supports it (see Agents)
      mode: stop
```

**Timeout precedence for the agent:** `--timeout` (CLI) → `task.timeoutSec` → agent `timeoutSec` → `defaults.timeoutSec` → 300 s.
**Check timeout:** `check.timeoutSec` → `defaults.timeoutSec` → 300 s.

Paths in the config (`tasksDir`, `runsDir`, `sandbox.exclude`) are resolved relative to the directory containing the config file.

---

## Tasks

Each task is a YAML or JSON file placed directly in `tasksDir` (for example `tasks/fix-slugify.yaml`). Task ids must be unique across the project.

```yaml
id: fix-slugify                    # lowercase letters, digits, '-' or '_'
name: slugify without leading or trailing dashes
description: >-                    # optional, shown in tooling
  A small helper module produces slugs with leftover dashes at both ends.
repo: app                          # repository directory, relative to the project root (default: ".")
prompt: |                          # the exact prompt sent to the agent
  The repository in app/ is a small Node.js package. Its test suite is failing...
setup:                             # optional commands run before the agent (shell, in the sandbox)
  - npm ci --ignore-scripts
checks:                            # at least one; all must exit 0
  - name: tests
    command: npm test
  - name: typecheck
    command: npm run typecheck
    timeoutSec: 90
timeoutSec: 120                    # optional agent timeout override for this task
tags: [sample, bugfix, javascript] # used by --tag filters
goldenPatch: fix-slugify.patch     # optional, relative to this task file; required by the oracle adapter
protect:                           # optional paths restored to the baseline before checks and diff
  - test
```

| Field | Required | Default | Notes |
| --- | --- | --- | --- |
| `id` | yes | — | `^[a-z0-9][a-z0-9_-]*$`, unique. |
| `name` | yes | — | Human-readable title. |
| `description` | no | `""` | Free-form. |
| `repo` | no | `.` | Relative to the project root. |
| `prompt` | yes | — | Sent verbatim to the agent. |
| `setup` | no | `[]` | Shell commands run in the sandbox before the agent; a failure fails the trial. |
| `checks` | yes | — | One or more `{ name, command, timeoutSec? }`; all must succeed. |
| `timeoutSec` | no | — | Agent timeout for this task. |
| `tags` | no | `[]` | Filter with `--tag <tag>` (a task matches if it has *any* selected tag). |
| `goldenPatch` | no | — | Patch file applied by the `oracle` agent; path relative to the task file. |
| `protect` | no | `[]` | Relative pathspecs (no absolute paths, no `..`, no `.git`, no leading `*`/`**`/`:`); a typo fails loudly instead of silently protecting nothing. |

### Authoring good tasks

- **Start from a real failure.** Copy the repository state *before* the fix, point `repo` at it, and write the prompt like an issue report: symptoms, files, expected behavior. Don't leak the solution.
- **Make checks decisive.** Prefer the project's real test suite plus typecheck/lint. A check that passes on `noop` protects nothing.
- **Protect the tests.** If agents can see or edit tests, list their directory in `protect` so the grade always uses the originals. Use pathspecs scoped to the relevant tree (e.g. `test`, `src/**/*.test.ts`).
- **Prove it with `oracle` and `noop`.** Export the reference fix with `git diff > tasks/fix.patch`, set `goldenPatch`, and run:
  ```bash
  evalforge run -a oracle -a noop
  ```
  A healthy task has `oracle` passing and `noop` failing. If `oracle` fails, the task is unsolvable as specified; if `noop` passes, the checks are too weak.
- **Measure reliability.** Use `-n 3` to `-n 5` for final numbers and watch pass@k, not just pass@1.
- **Keep setup deterministic.** Pin installs, avoid network where possible, and remember setup runs once per trial inside the sandbox.

### Multiple tasks and repositories

A project can contain many tasks, each pointing at its own `repo` (a fixture copy per task, a benchmark of real repositories cloned next to the config, etc.). Filter runs by id or tag:

```bash
evalforge run -t fix-slugify -t fix-parser
evalforge run --tag bugfix --tag python -a my-agent -n 3 -j 4
```

---

## Agents

Agents are declared under `agents:` as a name mapped to an adapter configuration. Every adapter accepts an optional `timeoutSec`.

### `oracle`

Applies the task's `goldenPatch` with `git apply --whitespace=nowarn --ignore-whitespace` inside the sandbox. Fails clearly if the task has no `goldenPatch`. Use it as a benchmark sanity check.

```yaml
agents:
  oracle:
    adapter: oracle
```

### `noop`

Does nothing and completes. The expected result on a healthy task is failure of at least one check.

```yaml
agents:
  noop:
    adapter: noop
```

### `command` — wrap any CLI agent

Spawns an executable inside the sandbox and treats exit code `0` as `completed`. Arguments, environment and working directory are fully controlled:

```yaml
agents:
  my-cli-agent:
    adapter: command
    command: my-agent          # resolved on PATH; .cmd/.bat shims work on Windows
    args:
      - "--prompt"
      - "{prompt}"
      - "--cwd"
      - "{workdir}"
      - "--print"              # non-interactive mode, auto-approve edits, etc.
```

Placeholders available in `args`:

| Placeholder | Value |
| --- | --- |
| `{prompt}` | The task prompt. |
| `{workdir}` | Absolute path of the trial sandbox (also the process cwd). |
| `{taskId}` | The task id. |
| `{trial}` | 1-based trial number. |

Environment variables injected into the child process (in addition to the inherited environment):

| Variable | Value |
| --- | --- |
| `EVALFORGE_PROMPT` | The task prompt. |
| `EVALFORGE_TASK_ID` | The task id. |
| `EVALFORGE_WORKDIR` | The sandbox path. |
| `EVALFORGE_TRIAL` | 1-based trial number. |

Notes:

- Arguments are passed without a shell and are escaped correctly, including on Windows `.cmd` shims. Prompts containing `&`, `|`, `<`, `>` or quotes are safe.
- **Windows:** `npm`-installed CLIs run through a `.cmd` shim, and `cmd.exe` cannot receive arguments containing line breaks. Keep task prompts on one line (YAML `prompt: >-`) or wrap the CLI in a script; see [the adapter guide](https://github.com/Bytech-Technology/evalforge/blob/main/docs/adapters.md#windows-cmd-shims-and-line-breaks).
- The process runs with its stdin closed, so the agent must run non-interactively (for example with auto-approval flags). Use the agent's non-interactive mode.
- stdout and stderr are captured (capped at 512 KB each) and become the trial transcript; long-running processes and their child processes are killed on timeout. Long output is truncated keeping the head and the tail, and the last 500 characters of stderr (or stdout) are kept as `agentOutcome.outputTail` and appended to `error` as `Output tail:` on failures and timeouts, so quota/rate-limit messages at the end of a log stay visible.
- Non-zero exit codes are reported as `error` with the exit code and signal; zero is `completed`.

Below are common patterns. Check each tool's current flags, and remember that the agent must be allowed to edit files inside the sandbox without prompting.

```yaml
agents:
  # OpenCode
  opencode:
    adapter: command
    command: opencode
    args: ["run", "{prompt}"]

  # Claude Code (non-interactive, auto-approve edits)
  claude-code:
    adapter: command
    command: claude
    args: ["-p", "{prompt}", "--permission-mode", "acceptEdits"]

  # OpenAI Codex CLI
  codex:
    adapter: command
    command: codex
    args: ["exec", "--full-auto", "{prompt}"]

  # Aider
  aider:
    adapter: command
    command: aider
    args: ["--yes-always", "--no-auto-commits", "--message", "{prompt}"]
```

Any API keys or config those CLIs need are inherited from your environment. EvalForge passes the prompt as a real argument (or via `EVALFORGE_PROMPT`), so wrap the CLI in your own small script if you need custom logic:

```yaml
  custom:
    adapter: command
    command: node
    args: ["./scripts/run-agent.mjs"]
    # scripts/run-agent.mjs reads process.env.EVALFORGE_PROMPT and cwd = sandbox
```

> The `command` adapter passes no token usage or cost information; those columns show `-` and `— (0/N)` for it (unknown cost, not `$0`). Exit code 0 is trusted as "completed".

### `openai` — OpenAI-compatible chat completions with file tools

Runs a complete agent loop against any endpoint implementing `POST {baseUrl}/chat/completions` with OpenAI-style `tools` / `tool_calls`. That includes OpenAI, OpenRouter, Groq, Together, Fireworks, local Ollama (`http://localhost:11434/v1`), vLLM, LM Studio and gateways.

```yaml
agents:
  gpt:
    adapter: openai
    model: gpt-4.1-mini
    apiKeyEnv: OPENAI_API_KEY          # default: OPENAI_API_KEY
    maxSteps: 24                       # 1..200, default 24
    maxOutputTokens: 4096              # optional -> max_tokens
    temperature: 0.2                   # optional, 0..2
    pricing:                           # optional, USD per million tokens
      inputPerMillion: 0.4
      outputPerMillion: 1.6
    timeoutSec: 180                    # optional, per-trial agent timeout

  openrouter-sonnet:
    adapter: openai
    baseUrl: https://openrouter.ai/api/v1
    apiKeyEnv: OPENROUTER_API_KEY
    model: anthropic/claude-sonnet-4.5
    headers:                           # optional extra request headers
      HTTP-Referer: https://example.com
      X-Title: EvalForge
    pricing:
      inputPerMillion: 3
      outputPerMillion: 15

  local-qwen:
    adapter: openai
    baseUrl: http://localhost:11434/v1
    model: qwen2.5-coder:14b
    # No apiKeyEnv variable set: the request is sent without an Authorization header.
```

How the loop works:

- Messages start with a short system prompt (work inside the repo, inspect before editing, write full file contents, keep changes minimal, don't touch `.git` or `node_modules`, finish with a summary and no tool calls) followed by the task prompt.
- The model is offered four function tools: `list_files`, `read_file` (with optional `startLine`/`endLine`), `write_file` (full content) and `delete_file`.
- **Tools are sandboxed to the trial workspace.** Absolute paths, `..` escapes and symlinks that leave the workspace are rejected. Writes and deletes inside `.git`, `node_modules` and `.evalforge` are refused. Tool errors are returned to the model as tool results so it can recover. `list_files` skips `.git`, `node_modules`, `.evalforge`, `dist` and `coverage`; `read_file` truncates at 60,000 characters.
- Each API response's `usage.prompt_tokens` / `usage.completion_tokens` is summed across steps. If `pricing` is configured, `costUsd` is computed as `inputTokens / 1e6 * inputPerMillion + outputTokens / 1e6 * outputPerMillion` and marked `costSource: "estimated"`, which feeds `estimatedCost` in summaries and comparisons. Without `pricing`, cost stays unknown (`null` totals, `— (N/M)` in reports) instead of becoming `$0`.
- The loop finishes when the model replies without tool calls. It fails with status `error` if the model exceeds `maxSteps` without a final answer, on non-2xx responses (with the API's error message), on invalid JSON, or when no `choices[0].message` is present.
- Timeouts are enforced across the whole trial (`AbortSignal.timeout`), not only per request.
- The API key is read from the environment variable named by `apiKeyEnv` at run time. If it is unset, the request is sent **without** an `Authorization` header — useful for local servers, and `evalforge validate` prints a warning for it. The key is never written to config, transcripts or reports.

The transcript lists each step concisely (`[step 1] tool read_file src/text.js -> ok`, `[step 2] assistant: …`, `[final] …`), and the full run JSON is what powers the HTML report.

### Quota and rate-limit policy (all adapters)

Long benchmarks against free tiers or rate-limited APIs get interrupted mid-run. Any agent — `command`, `openai`, `oracle` or `noop` — accepts an optional `quota` block that recognizes rate-limit outcomes and decides what to do with them:

```yaml
agents:
  opencode-free:
    adapter: command
    command: opencode
    args: ["run", "--auto", "--model", "opencode/deepseek-v4.1-flash-free", "{prompt}"]
    timeoutSec: 300
    quota:
      pattern: 'free[-_. ]?(?:usage[-_. ]?)?limit|quota|rate[ _-]?limit|too many requests|\b429\b'  # default
      flags: "i"                 # default
      mode: wait                 # stop (default) | wait
      cooldownSec: 60            # default 60: pause between probes/retries in wait mode
      maxWaitSec: 1800           # optional: stop waiting and pause the run after this budget
      probe:                     # optional: exits 0 once the limit is gone (runs in the project root)
        command: opencode
        args: ["run", "--auto", "--model", "opencode/deepseek-v4.1-flash-free", "Reply with exactly: OK"]
        timeoutSec: 150
```

| Field | Default | Meaning |
| --- | --- | --- |
| `pattern` | `DEFAULT_QUOTA_PATTERN` (see above) | Regular expression matched against the failed agent outcome. Must compile. |
| `flags` | `"i"` | RegExp flags (for example `"i"`, `"im"`). Invalid flags are rejected by `validate`. |
| `mode` | `"stop"` | `stop` pauses the run as soon as a quota outcome is seen; `wait` sleeps, probes and retries the trial. |
| `cooldownSec` | `60` | Seconds to sleep before each probe/retry in `wait` mode. |
| `maxWaitSec` | unset | Optional upper bound for total waiting per deferred trial in `wait` mode; when exhausted the run pauses instead of retrying forever. |
| `probe` | unset | Optional `{ command, args, timeoutSec }` (defaults `args: []`, `timeoutSec: 60`). Exit code `0` means the quota recovered. |

How it behaves:

- Only outcomes with status `error` (non-zero exit, or an adapter error) are checked; completed or timed-out trials never become quota events. The pattern is matched against `outputTail`, then `error`, then the transcript. Zero-length matches are ignored, so a permissive pattern such as `x*` cannot defer everything.
- A matched attempt is **deferred**: the trial is not graded (no protected-path restore, diff or checks run), gets `status: "deferred"` and is never counted as a failure. Deferred attempts are excluded from pass rate, pass@k, cost, tokens and error counts, kept as history in `deferredAttempts` and listed separately in reports. On resume or retry the same trial runs again; a later pass is what counts.
- `mode: stop` saves the checkpoint and pauses the run (exit code `3`). In-flight trials finish first. The deferred trial stays pending and is retried by `evalforge run --resume`.
- `mode: wait` takes a per-agent FIFO lock (so parallel trials of the same agent do not stampede the quota while a probe is running), sleeps `cooldownSec`, runs `probe` when configured (a failed probe keeps waiting), then retries the same trial. When `maxWaitSec` is exhausted the run pauses with `waitBudgetExhausted: true`, again leaving the trial pending for `--resume`.
- In `wait` mode a zero `cooldownSec` requires a `probe` or `maxWaitSec`; the config schema rejects it so a missing probe cannot spin in a hot loop.
- Without a `quota` block, nothing changes: a non-zero exit is just a normal failed trial.

A complete OpenCode free-tier recipe — including the wrapper used to isolate state and the probe command — lives in the [evalforge-benchmarks repository](https://github.com/Bytech-Technology/evalforge-benchmarks). See [Long runs: batches, resume and quota](#long-runs-batches-resume-and-quota) for how checkpoints and `--resume` interact with quota pauses.

---

## CLI reference

```text
evalforge init [dir]                Scaffold a sample project (default: current directory)
evalforge validate [options]        Validate config, tasks, repos and golden patches
evalforge run [options]             Run the benchmark suite
evalforge runs [options]            List saved runs, newest first
evalforge compare <base> [candidate]  Compare two saved runs (default: latest)
evalforge report [runId] [options]  Generate the HTML report for a saved run (default: latest)
```

Global options: `-v, --version`, `-h, --help`.

All commands accept `-c, --config <path>` to point at a config file (otherwise EvalForge searches the current directory).

### `evalforge run`

| Option | Description |
| --- | --- |
| `-c, --config <path>` | Config file to use. |
| `-a, --agent <name>` | Agent to run; repeatable; default: all configured agents. |
| `-t, --task <id>` | Task id to run; repeatable; default: all tasks (combined with `--tag` by intersection). |
| `--tag <tag>` | Only tasks having this tag; repeatable (a task matches if it has any of them). |
| `-n, --trials <count>` | Trials per task per agent (1..50); overrides `defaults.trials`. |
| `-j, --concurrency <count>` | Maximum trials running in parallel (1..32); overrides `defaults.concurrency`. |
| `--timeout <seconds>` | Override the agent timeout for every trial (not the checks or setup). |
| `--keep-sandboxes` | Keep sandbox directories for debugging; paths are recorded on each trial and printed under its result line. |
| `--quiet` | Hide live progress (`START` lines / live TTY line). Trial results, the summary and save paths are still printed. |
| `--json` | Print only the full run result JSON to stdout (progress output is suppressed). |
| `--report <path>` | Write the HTML report to a custom path (in addition to the default copy in the run folder). Ignored while the run is paused. |
| `--resume [runId]` | Continue an incomplete run from its checkpoint (default: the most recent resumable run). Uses the saved plan; cannot be combined with `-a`, `-t`, `--tag`, `-n` or `--no-save`. |
| `--limit <count>` | Process only the next N tasks that still have pending trials, then pause with a resumable checkpoint (works with `--resume` too). |
| `--no-save` | Do not save the run to `runsDir` (no folder is created, no checkpoint is written; `--report` still works when the run completes). |
| `--open` | Open the HTML report in the default browser when the run finishes. |

Exit codes:

- `0` — the run completed, even if trials failed; EvalForge is a benchmark, not a pass/fail gate.
- `3` — the run is incomplete but still pending work: `--limit` reached its batch or a `quota` policy paused it. With saving enabled the checkpoint is stored and the output says how to resume (`evalforge run --resume <runId>`); `--json` prints the partial result including `pause`.
- `1` — the run cannot be performed: missing or invalid config, unknown agent/task, no tasks matched, invalid or conflicting options, an integrity problem on resume, or I/O failures.

### `evalforge runs`

Lists saved runs with start time (UTC), agents, number of trials, passed trials, duration and total cost with coverage (`N/M` trials with cost; `—` for unknown). Incomplete runs with a checkpoint are listed below the table (completed trials, agents and why they paused); `--json` still prints only the completed runs, newest first.

### `evalforge compare <base> [candidate]`

Compares two saved runs (candidate defaults to the latest) after checking `suiteFingerprint` compatibility, and prints overall deltas, a per-agent table with cost coverage and the tasks that regressed, improved, were added, removed or modified. When the benchmark changed (`benchmarkChanged: true`), the output warns about it and per-task comparisons are restricted to common, unmodified tasks. `--json` prints the full comparison; `--fail-on-regression` exits with code `1` when any comparable task regressed or the overall pass rate dropped, and refuses to gate when the suite is incompatible unless `--allow-incompatible-suites` is passed (which forces an informational comparison and gates only on comparable tasks). See [Comparing runs and CI gates](#comparing-runs-and-ci-gates).

### `evalforge report [runId]`

Re-renders `report.html` for a saved run (default: `latest`). `-o, --output <path>` writes elsewhere; `--open` opens it in the browser. Run ids are validated, so `report` cannot be used to read paths outside `runsDir`.

### `evalforge validate`

Loads the config and every task, checks that each `repo` directory and `goldenPatch` file exists, warns when an `openai` agent's `apiKeyEnv` is not set, lists missing agents/tasks, and exits `1` with a list of problems if anything is wrong. It does not run anything.

With `--verify`, it also proves every task is solvable: each repo is copied to a throwaway sandbox, `setup` runs, the `goldenPatch` is applied and every check must exit `0`. The original repositories are never modified. This catches stale golden patches and checks that fail even with the reference fix; it is slower than a plain validate because it runs the full check suite per task.

---

## Reports and saved runs

By default every run is saved to `<runsDir>/<runId>/`:

```text
.evalforge/runs/
└── 20261218-012355-c25f/
    ├── run.json        # complete run: manifest, every trial, checks, diff patches, transcript, tokens, cost
    ├── report.html     # self-contained HTML report (also regenerable with `evalforge report`)
    └── checkpoint.json # only while incomplete: plan, completed + deferred trials, pause info (v0.4+)
```

Run ids are UTC-stamped with a random suffix. Writes are atomic (temp file + rename). `run.json` contains no API keys, but it does include transcripts, diffs and check output as reported by the agents and commands, so treat saved runs as potentially sensitive. While a run is incomplete only `checkpoint.json` exists; once every planned trial has a scored result the checkpoint is deleted as `run.json` and `report.html` are written. See [Long runs: batches, resume and quota](#long-runs-batches-resume-and-quota).

Runs saved by v0.3 have `schemaVersion: 3` and a `manifest` with three reproducibility fingerprints: `suiteFingerprint` (effective repo content — tracked changes, untracked files and fixtures — plus base revision, dirty flag, resolved tasks, golden patch hash and suite config), `environmentFingerprint` (OS, architecture, release, Node.js, Git, EvalForge version and detected lockfile hashes) and `agentFingerprints` (per selected agent: provider, requested model, generation parameters, redacted adapter config, adapter version, `cliVersion` and provider-reported model metadata). The manifest also keeps the redacted effective config, `configHash`, every task definition and the sanitized repository/environment/agent details. Secrets are redacted before hashing and saving. Changing only the model or agent configuration changes the agent fingerprint but not the suite fingerprint. Runs saved by v0.2 (`schemaVersion: 2`) keep only `configHash`, config and tasks, and v0.1 runs have no manifest; both keep loading and rendering without the new fields.

The HTML report is a single static file with inline CSS, an inline enhancement script and a JSON data island (`<script type="application/json" id="evalforge-run">`) and **no external requests, fonts or scripts**. It ships dark and light themes (follows `prefers-color-scheme`, with a toggle that remembers your choice), and it stays readable with JavaScript disabled. It includes:

- **Overview:** pass rate and passed/trials, agents, tasks and trials per task, duration and concurrency, cost (with `N/M trials with cost` coverage) and tokens in/out. The leaderboard header also flags agent or harness errors.
- **Where the time went:** an aggregate stacked bar of phase totals (sandbox, setup, agent, protect, checks, diff) across all timed trials, shown when the run has per-phase timings.
- **Leaderboard:** agents ranked by pass rate, with per-task pass badges, **Agent time** and **Total time** as separate columns, tokens in/out and cost with coverage. Unknown cost renders as `— (0/N)`, a real zero as `$0.00 (N/N)`, and a partial ratio means the total covers only the trials that reported cost.
- **pass@k:** shown when agents ran more than one trial per task.
- **Task coverage:** each task with tags and which agents solved it.
- **Run manifest:** the config, suite and environment hashes, per-repo revision/dirty/content hash, lockfile hashes, agent fingerprints with provider-reported model metadata, and per task its prompt, setup commands, checks, protected paths and golden patch hash (v0.2 runs show only the legacy config hash and task definitions).
- **Trial details:** a sticky toolbar (search across tasks, paths, checks and transcripts; filter by status, agent or task; expand/collapse all; press `/` to focus search) over collapsible per-agent sections with every trial: status, failure reason, per-phase timing chips and a stacked timing bar, checks (command, exit code, duration, captured output), diff stats with collapsible unified patches per changed file and transcript.
- **Deferred attempts (v0.4+):** when a quota policy deferred an attempt, the report shows a separate **Deferred attempts** panel (with a `DEFERRED` pill and the matched quota message) and the header notes how many times the run was resumed. Deferred attempts never appear as `FAIL` and do not affect any metric.

Runs saved before v0.2 have no per-phase timings, manifest or diff patches; their reports still render, with `—` in the Agent time column, no timing bar, no timing overview and no manifest panel. For v0.2 runs the manifest panel omits fingerprints that did not exist yet; `runs --json` returns `null` for missing fingerprints and the `runs` table prints `-`.

Every dynamic value (agent names, task names, diffs, transcripts, errors, check output) is HTML-escaped — including the trial search index — and the embedded JSON escapes `<` (plus the U+2028/U+2029 line separators), so it cannot close its `<script>` block. Reports can be shared as files or published as static artifacts.

The console output uses the same data:

```text
PASS oracle · fix-slugify t2 · 4.1s (agent 1.5s) · +2 -1
FAIL noop · fix-slugify t1 · 3.8s (agent 0ms) · +0 -0
     reason: check "tests" failed

Summary · 3/6 trials passed (50.0%) in 11.9s · cost — (0/6)
Agent   Pass rate  Passed  Avg agent / total  Tokens in / out     Cost  Errors
------  ---------  ------  -----------------  ---------------  -------  ------
oracle     100.0%     3/3     1.5s / 4.2s                -  — (0/3)       0
noop         0.0%     0/3      0ms / 3.7s                -  — (0/3)       0

pass@k
  oracle                 pass@1 100.0% · pass@2 100.0% · pass@3 100.0%
  noop                   pass@1 0.0% · pass@2 0.0% · pass@3 0.0%
```

---

## Long runs: batches, resume and quota

A long suite (many tasks × agents × trials) does not have to finish in one sitting, and a free-tier rate limit does not have to poison its results. With the default `--save`, every scored trial is persisted to `<runsDir>/<runId>/checkpoint.json`; `run.json` and `report.html` are written only when the whole plan is complete.

```bash
# Run the first 5 tasks with pending trials and pause with exit code 3
evalforge run --limit 5

# Continue the most recent incomplete run, 5 more tasks at a time
evalforge run --resume --limit 5
evalforge run --resume --limit 5

# Finish the rest; this writes the single run.json + report.html for the whole run
evalforge run --resume

# Same, by explicit id; list completed runs and incomplete checkpoints
evalforge run --resume 20261229-101500-ab12
evalforge runs
```

**Batches (`--limit N`).** The run keeps its original plan (agents, tasks and trials per task). `--limit N` picks the next N tasks in that plan that still have pending trials and processes all their pending jobs. Tasks already completed are skipped; a task left half-done by a quota pause counts as one of the N and only runs its pending trials. When work remains after the batch, the run pauses with reason `limit`.

**Resuming (`--resume [runId]`).** The resumed run reuses the same id, `startedAt`, manifest and plan, skips trials that already have a scored result, and merges everything into one final result in the original task → agent → trial order. Without an id it picks the most recent run that has a valid checkpoint. `startedAt` stays original; `resumedTimes` counts how many times the run was continued; `durationMs` is the active running time summed across invocations (time spent paused between invocations is not counted).

**Integrity checks.** On resume EvalForge rebuilds the suite manifest and refuses to continue when `suiteFingerprint` changed (task definitions, prompts, checks, golden patches or repository content are different), when a planned task or agent no longer exists in the project, or when the checkpoint file is corrupt; a run with a `run.json` is already complete and cannot be resumed. Changing only agent settings such as the `quota` policy does not block a resume. `--resume` cannot be combined with selection flags (`-a`, `-t`, `--tag`, `-n`) or `--no-save`, since the saved plan decides what runs; `-j`, `--timeout`, `--keep-sandboxes`, `--limit`, `--report` and `--open` are allowed.

**Pauses.** A run pauses when `--limit` leaves pending work or when a `quota` policy fires (see [Quota and rate-limit policy](#quota-and-rate-limit-policy-all-adapters)). In-flight trials finish and are saved before the pause. The returned `RunResult` (and the `--json` output) is the partial result with a `pause` object:

```json
{
  "reason": "quota",
  "mode": "stop",
  "agent": "opencode-free",
  "message": "Agent \"opencode-free\" hit a quota/rate limit (matched \"Free usage limit\"). Checkpoint saved; resume with: evalforge run --resume 20261229-101500-ab12",
  "completedTrials": 42,
  "totalTrials": 300,
  "remainingTrials": 258,
  "deferredTrials": 1
}
```

`reason` is `"quota"` or `"limit"`; `waitBudgetExhausted: true` is present when `wait` mode gave up after `maxWaitSec`. No `run.json` or `report.html` is written while paused (`--report` is ignored until the run completes), and the CLI exits with code `3`.

**Crash safety.** If the process is killed or the machine loses power, the last checkpoint stays on disk (one trial might have to be repeated if it was mid-flight). `evalforge runs` lists it as "in progress when interrupted" and `--resume` continues from there. The checkpoint is written atomically and serially after every scored trial; if it cannot be written the run fails with a clear error instead of silently losing progress. There is no cross-process lock: do not resume or run the same run id from two processes at the same time.

**Deferred attempts.** Quota-aborted attempts are stored in `deferredAttempts` (history, never scored) and retried on `--resume` or automatically in `wait` mode. They keep `status: "deferred"`, are printed as `DEFERRED` in the console, and appear in their own **Deferred attempts** panel in the HTML report with a `Deferred` option in the status filter. `runs --json`, `compare`, pass rate, pass@k, cost, tokens and error counts ignore them.

**Compatibility.** New runs are still `schemaVersion: 3`; `deferredAttempts`, `resumedTimes` and `pause` are optional fields, so existing v1/v2/v3 runs keep loading, rendering and comparing unchanged. Folders without `run.json` (incomplete runs) are ignored by `listRuns`, `report` and `compare`. `checkpoint.json` is only created by the CLI (or when the programmatic API passes `checkpoint: true`); direct `runSuite` callers that do not opt in keep the in-memory behaviour.

---

## Comparing runs and CI gates

A single run answers "what happened today". Comparing two runs answers "did this change help?".

```bash
# Run the suite with the new model/prompt/config, then compare against a known-good run
evalforge run -a my-agent -n 3
evalforge compare 20261218-031634-bedb latest
```

```text
Compare 20261218-031634-bedb → 20261218-041522-7ac1
Overall  66.7% (2/3) → 75.0% (3/4)  +8.3 pts  ·  duration 5.0s → 4.0s (-1.0s)  ·  cost $0.04 (3/3) → $0.03 (4/4) (-$0.0040)

Agent       Base pass  Candidate pass     Δ pass  Avg agent time  Δ agent time    Δ cost  Cost coverage
-------  ------------  --------------  ---------  --------------  ------------  --------  -------------
agent-a   50.0% (1/2)    100.0% (2/2)  +50.0 pts     1.5s → 1.0s        -500ms  -$0.0050      2/2 → 2/2
agent-b  100.0% (1/1)     50.0% (1/2)  -50.0 pts   500ms → 500ms           0ms  +$0.0010      1/1 → 2/2

Regressions
  agent-b · task-1: 100.0% (1/1) → 0.0% (0/1)
Improvements
  agent-a · task-2: 0.0% (0/1) → 100.0% (1/1)
Added: agent-b · task-2
```

Before comparing, EvalForge checks that both runs share the same `suiteFingerprint` (effective repo content, base revision, dirty state, resolved tasks and suite config). If the fingerprints differ, the comparison is marked `benchmarkChanged: true`, prints a **Benchmark changed** warning, labels the overall delta as not comparable, lists added/removed/modified tasks (with changed fields) and restricts per-task comparison to common, unmodified tasks. Runs saved before v0.3 have no fingerprint: they are marked `suiteCompatibility: "unknown"` with an **unverified** warning. The JSON output adds `suiteCompatibility`, `benchmarkChanged`, `baseSuiteFingerprint`, `candidateSuiteFingerprint` and `taskChanges`.

Costs are explicit rather than defaulting unknown to zero. Runs, agents and comparison sides expose `costAvailable`, `costCoverage` (`withCost`/`total`/`rate`), `reportedCost` and `estimatedCost`; `totalCostUsd` is `null` when no trial has cost and otherwise sums only trials with cost. A real zero shows as `$0.00 (N/N)`, unknown as `— (0/N)`, and partial coverage as `$0.03 (2/3)`.

`--json` prints the full comparison for dashboards, and `--fail-on-regression` exits with code `1` when any comparable task regressed or (for a compatible suite) the overall pass rate dropped, which makes it usable as a CI gate. If `benchmarkChanged` is `true`, the gate refuses to run and exits `1` instead of declaring regressions across incompatible suites; pass `--allow-incompatible-suites` to force an informational comparison where the gate only evaluates common, unmodified tasks.

Before spending tokens, `evalforge validate --verify` proves the benchmark itself is healthy: it copies each repo to a sandbox, runs `setup`, applies the golden patch and requires every check to pass. A stale patch or a check that fails with the reference fix is reported before any agent runs.

See [`docs/comparing-runs.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/comparing-runs.md) for the comparison metrics, the run manifest, full diff storage and a GitHub Actions example.

---

## Security and isolation model

EvalForge is designed so that running untrusted agents against untrusted tasks doesn't endanger the host repository or leak obvious secrets. It is a **practical sandbox, not a hardened security boundary**.

What it guarantees:

- **Your repository is never modified.** Agents and checks only ever run in a temporary copy; the copy is deleted after each trial.
- **No VCS history or installed dependencies are copied.** `.git`, `.evalforge`, `node_modules`, the project's `tasksDir`/`runsDir` and `sandbox.exclude` paths are excluded. A symlinked `node_modules` is not actually read-only — see the limits below.
- **Secret env files stay out.** `.env` and every `.env.*` file are skipped (`.env.example`, `.env.sample`, `.env.template` and `.env.dist` are kept as templates). This applies to every directory in the repository.
- **Protected paths are enforced by the harness.** `protect` restoration is anchored to the baseline commit SHA after the agent finishes, before checks and before the diff. A rogue agent that edits tests, creates new files inside them, stages changes or commits them still gets graded on the original tests. Pathspecs are validated at load time; a pathspec that matches nothing in the baseline is tolerated, while an actual restore failure fails the trial.
- **Built-in API tools cannot escape the workspace.** `resolveInside` rejects absolute paths and `..`, write/delete reject `.git`, `node_modules` and `.evalforge`, parents are checked after resolving symlinks (including dangling ones), and `write_file` rejects symbolic links as write targets, using `O_NOFOLLOW` on POSIX.
- **Reports are inert.** No external resources or network calls; all dynamic output is escaped, the small inline enhancement script carries no run data, and the embedded run JSON is serialized with `<`, U+2028 and U+2029 escaped.
- **Secrets stay in the environment.** API keys are read from env vars per request and never serialized into runs.
- **Path traversal is rejected** for run ids, `protect` pathspecs and report paths.

What it does **not** guarantee:

- The sandbox is a directory under your OS temp folder, **not a container or VM**. A `command` adapter or a check command runs with your user's privileges and can read anything your user can read (host files, `~/.ssh`, env vars such as API keys) or make network requests. Only use agents and tasks you trust, or run EvalForge inside a container/VM with limited credentials for untrusted code.
- Symlinking `node_modules` shares the repository's installed dependencies with the sandbox. A malicious sandbox process could modify them on disk. Set `sandbox.linkNodeModules: false` (and install dependencies in `setup` if needed) when evaluating untrusted code.
- The `openai` adapter's file tools restrict paths, but the model's **reasoning is not confined** to them — it can't execute code itself, only call those four tools. Providers you call receive your prompts and file contents according to their policies.
- `protect` only covers the paths you list. Protect every directory or file that influences grading (tests, fixtures, snapshot files, check scripts). Test code under `protect` yourself.
- Check and setup commands are run through the system shell with full shell syntax by design.

---

## Programmatic API

Everything the CLI does is exported from the `evalforge-cli` package (ESM, TypeScript types included):

```ts
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
    loadProject,
    renderReport,
    runSuite,
    saveRun,
    summarizeResults,
    writeFileAtomic,
} from "evalforge-cli";

const project = await loadProject("evalforge.config.yaml");

const run = await runSuite({
    project,
    agentNames: ["oracle", "my-agent"],
    tags: ["bugfix"],
    trials: 3,
    concurrency: 4,
    version: "0.4.0",
    // Opt in to resumable runs: checkpoint after every trial, and pause after at most 5 tasks.
    // Continue later with `resumeRunId: run.id` (or any run id reported by listResumableRuns).
    checkpoint: true,
    limitTasks: 5,
    onProgress(event) {
        if (event.type === "trial:done") {
            const { agent, taskId, trial, passed, durationMs } = event.trial;
            console.log(`${passed ? "PASS" : "FAIL"} ${agent} ${taskId} t${trial} (${durationMs} ms)`);
        }
    },
});

if (run.pause) {
    console.log(`Paused (${run.pause.reason}): ${run.pause.remainingTrials} trials left in ${run.id}`);
} else {
    const dir = await saveRun(project.runsDir, run);
    await writeFileAtomic(path.join(dir, "report.html"), renderReport(run));
    console.log(run.summary.agents.map((a) => `${a.agent}: ${a.passRate} (${a.passAtK})`));
}

// Pure helpers
const summary = summarizeResults(run.results, run.durationMs);
await writeFile("summary.json", JSON.stringify(summary, null, 2));
```

Main exports:

| Export | Purpose |
| --- | --- |
| `loadProject`, `findConfigFile`, `CONFIG_FILE_NAMES` | Load and validate a project. |
| `runSuite` | Execute a benchmark run and return a `RunResult`; supports filtering, progress callbacks and per-trial hooks. Options `checkpoint`, `resumeRunId` and `limitTasks` enable resumable batches and quota pauses; `onProgress` emits `trial:deferred`, `quota:wait`, `quota:retry` and `run:paused`. |
| `isDeferredTrial` | True when a trial outcome was deferred by a quota policy and must not be scored. |
| `findQuotaMatch`, `compileQuotaPattern`, `quotaOutputText`, `runQuotaProbe` | Quota/rate-limit detection helpers (match against an `AgentOutcome`, compile a policy regex, run a probe command). |
| `summarizeResults`, `passAtK`, `computePassAtK` | Metrics and the unbiased pass@k estimator. |
| `summarizeCost`, `trialCost` | Explicit cost model: reported vs estimated cost, availability and coverage, without treating unknown as zero. |
| `createSandbox`, `restoreBaselinePaths`, `getDiffStats`, `commitBaseline` | Sandbox lifecycle primitives. |
| `verifyTasks` | Verify every task in a sandbox: setup, golden patch and checks. |
| `compareRuns`, `formatComparison` | Compare two `RunResult`s and render the comparison. |
| `buildRunManifest`, `applyReportedAgentMetadata` | Build the redacted, fingerprintable run manifest and merge provider-reported model metadata. |
| `saveRun`, `loadRun`, `listRuns`, `getLatestRun`, `runDir`, `writeFileAtomic`, `isSafeRunId` | Run storage. |
| `checkpointPath`, `writeCheckpoint`, `loadCheckpoint`, `deleteCheckpoint`, `listResumableRuns`, `getLatestResumableRun` | Incremental checkpoints for resumable runs. |
| `renderReport` | Build the self-contained HTML report. |
| `formatTrialLines`, `buildConsoleLeaderboard`, `formatRunSummary`, `trialFailureReason`, `renderTable`, `formatCostValue`, `formatCostCoverage` | Console rendering. |
| `createAdapter`, `executeTool`, `resolveInside`, `FILE_TOOL_DEFINITIONS`, `TOOL_NAMES` | Adapter factory and built-in file tools. |
| `configSchema`, `taskSchema`, `openaiAgentSchema`, `commandAgentSchema`, `quotaPolicySchema`, `quotaProbeSchema`, `DEFAULT_QUOTA_PATTERN`, … | Zod schemas for config and tasks. |
| `buildProgram`, `main`, `getVersion`, `scaffoldProject`, `sampleProjectFiles` | CLI and scaffolding. |

Types: `RunResult`, `RunManifest`, `RunManifestTask`, `RunManifestRepo`, `RunManifestEnvironment`, `RunManifestLockfile`, `RunManifestAgentInfo`, `TrialResult`, `TrialTimings`, `TrialPhase`, `RunSummary`, `AgentSummary`, `CostSummary`, `CostCoverage`, `CostSource`, `RunComparison`, `CompareMetrics`, `AgentSideMetrics`, `SuiteCompatibility`, `TaskDefinitionChange`, `RunCheckpoint`, `RunPlan`, `RunPauseInfo`, `RunPauseReason`, `ResumableRunInfo`, `QuotaPolicyConfig`, `QuotaProbeConfig`, `QuotaMatch`, `QuotaProbeResult`, `AgentAdapter`, `AgentOutcome`, `AgentRunContext`, `LoadedProject`, `LoadedTask`, `DiffStats`, … See `dist/index.d.ts` for the complete surface.

---

## Development

```bash
npm install
npm run dev -- --help      # run the CLI from TypeScript sources (tsx)
npm run build              # compile src/ to dist/ (tsc)
npm run typecheck          # tsc --noEmit for src/ and for tests/
npm test                   # Vitest suite (unit + end-to-end + CLI)
npm run test:coverage      # same suite with V8 coverage and enforced thresholds
npm run lint               # oxlint (warnings are errors)
npm run bench              # synthetic sandbox/diff benchmark (docs/performance.md)
npm run smoke:pack         # pack, inspect and install the tarball in a clean consumer project
npm pack --dry-run         # inspect the published tarball contents
```

`npm pack` / `npm publish` rebuild `dist/` first (`prepack`), and `npm publish` runs the full gate (`prepublishOnly`: lint, typecheck, the coverage suite with enforced thresholds, build and `smoke:pack`). `npm run smoke:pack` packs the tarball into a throwaway directory, asserts it ships only runtime files (no `src/`, tests, scripts or internal roadmap), installs it in a clean consumer project and exercises `--version`, `init`, `validate --verify`, `run`, `runs`, `compare`, `report` and the programmatic API. CI runs the same script on Linux and Windows, plus lint, typecheck, tests, coverage thresholds, CodeQL and weekly Dependabot updates.

Project layout:

```text
src/
  cli.ts              Commander CLI (init, validate, run, runs, compare, report)
  scaffold.ts         Templates for `evalforge init`
  config/             Zod schemas (schema.ts) and project/task loading (load.ts)
  adapters/           Adapter contract, oracle/noop, command, OpenAI-compatible, file tools
  core/               Sandbox + git baseline, runner pool, checks, verify, compare, manifest, stats, storage, types
  report/             Self-contained HTML report, comparison and console rendering, live progress
  utils/              Process execution, formatting, logging, errors
scripts/bench.ts      Synthetic sandbox/restore/diff benchmark behind `npm run bench`
scripts/smoke-pack.ts Tarball smoke test behind `npm run smoke:pack` and `npm publish`
tests/                Vitest suites: unit, adapters (HTTP mock server), sandbox, progress, verify, compare, e2e, CLI
docs/                 Guides: writing tasks, adapters, security model, performance, comparing runs
examples/real-world/  Three-task benchmark built from two public repositories
.github/workflows/    CI matrix + tarball smoke test, CodeQL, npm publish (provenance)
tsconfig.test.json    Typechecks the test suite (used by `npm run typecheck`)
```

The test suite covers the file tools and path escapes (including symlink escapes), adapter contracts against a local mock chat-completions server (tool loop, usage/cost, errors, timeouts, `maxSteps`, reported model metadata), config/task validation, pass@k, the explicit cost model (reported, estimated, real zero and unknown costs with coverage), storage safety, report escaping and data-island integrity, the anti-cheat `protect` restore (including batched restore), per-phase timings, diff-before-checks ordering, live progress rendering, `--quiet`, legacy runs without timings, task verification, suite-compatible comparison (matching suites, added/removed/modified tasks, incompatible suites and the override gate flag), the run manifest and reproducibility fingerprints (dirty trees, untracked files, golden patches, lockfiles, agent changes and secret redaction), and the full CLI workflow (`init → validate → run → runs → compare → report`).

See [`docs/`](https://github.com/Bytech-Technology/evalforge/tree/main/docs) for deeper guides:

- [`docs/writing-tasks.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/writing-tasks.md) — authoring tasks that are decisive and fair.
- [`docs/adapters.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/adapters.md) — wiring CLI agents and OpenAI-compatible providers.
- [`docs/security.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/security.md) — isolation details, threat model and limits.
- [`docs/performance.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/performance.md) — measured sandbox/restore/diff costs and how to reproduce them.
- [`docs/comparing-runs.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/comparing-runs.md) — run comparison, task verification, the run manifest and CI gates.

---

## Limitations and roadmap

Current scope (v0.4):

- Adapters: `oracle`, `noop`, `command`, `openai`. Custom adapters are possible through the programmatic API (`AgentAdapter`) but not yet auto-loaded from config.
- The `openai` adapter is a minimal file-tool agent loop (four tools, no shell), not a full coding agent with a terminal; for terminal-capable agents use `command`.
- Cost is only computed when `pricing` is configured (marked as estimated); token counts come from the provider's `usage` field. Adapters that do not report cost (such as `command`) show unknown cost with `0/N` coverage instead of `$0`.
- Sandbox creation copies the repository tree; very large repositories pay that cost on every trial. `sandbox.exclude` and `linkNodeModules` keep it manageable.
- Diff patches are truncated to 24 KiB / 400 lines per file so reports stay shareable; binary files keep stats only.
- `compare` works on saved runs in `runsDir`; it does not fetch remote baselines.
- Resumable runs have no cross-process lock: resuming the same run id from two processes at once is not supported. A paused run is not a saved run until it completes (`runs --json`, `report` and `compare` only see completed runs); `--json` and the programmatic API expose the partial state.
- No web dashboard, no database, no remote execution: runs are JSON files and HTML documents on disk.

Natural next steps: more first-class adapters (Anthropic Messages, OpenAI Responses, MCP tool servers), containerized sandboxing, and baseline snapshots for CI.

---

## License

[MIT](https://github.com/Bytech-Technology/evalforge/blob/main/LICENSE). Contributions and task packs are welcome. See [CONTRIBUTING.md](https://github.com/Bytech-Technology/evalforge/blob/main/CONTRIBUTING.md) and [SECURITY.md](https://github.com/Bytech-Technology/evalforge/blob/main/SECURITY.md).
