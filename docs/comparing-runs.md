# Comparing runs, verifying tasks and CI gates

EvalForge is useful for a single measurement, but its main value is comparing measurements:
the same tasks, the same checks, a different agent, prompt, model or commit. This guide covers the
tools built for that workflow.

## `evalforge compare`

```bash
evalforge compare <base> [candidate]
```

`candidate` defaults to the latest saved run. Both arguments are run ids (`latest` is accepted for
the candidate). Before computing deltas the command compares the `suiteFingerprint` of both runs, so
a benchmark that changed is flagged instead of silently producing a misleading comparison. It then
prints an overall delta, a per-agent table with cost coverage, and the tasks that regressed,
improved, were added or were removed.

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

Details:

- **Suite compatibility** is checked first. `suiteFingerprint` (see below) covers the effective
  repository content, base revision, dirty state, resolved task definitions and suite config.
  `suiteCompatibility` is:
  - `match` — both runs have the same `suiteFingerprint`; deltas are directly comparable.
  - `mismatch` — both runs have fingerprints and they differ. `benchmarkChanged` is `true` and the
    output starts with a **Benchmark changed** warning showing the short base and candidate suite
    fingerprints. The overall row is labelled `Overall (not comparable)`.
  - `unknown` — at least one run was saved before v0.3 and has no `suiteFingerprint`. The output shows
    **Suite compatibility unverified** and still detects task-definition changes when manifests are
    available.
- **Task changes.** `taskChanges` lists tasks added to, removed from or modified in the candidate
  suite, with the changed fields for modified definitions (`prompt`, `checks`, `setup`, `repo`,
  `repoRevision`, `goldenPatch`, `protect`, `tags`, `timeoutSec`, …). The text output lists them
  under `Task changes`. When `benchmarkChanged` is `true`, per-task comparison is restricted to
  tasks that exist unmodified in both runs: added, removed and modified tasks are never counted as
  regressions or improvements.
- **Overall pass rate** is `passed trials / total trials` across each run, so comparing runs with
  different agents or task filters changes the denominator. Keep the filters identical when the
  number has to be comparable. When `benchmarkChanged` is `true`, read this delta as informational
  only.
- **Deferred attempts are never compared.** Trials with `status: "deferred"` (aborted by a `quota`
  policy and retried later) are excluded from both sides: pass rate, pass@k, cost, tokens, errors,
  per-agent rows and per-task statuses only look at scored (`passed`/`failed`) trials, and an agent
  whose only attempts were deferred gets no row. A completed run stores those attempts in the
  optional `deferredAttempts` history (shown only in the HTML report), so two runs with the same
  scored results compare identically even if one needed quota pauses or resumes (`resumedTimes`).
- **Avg agent time** uses `timings.agentMs`, so harness overhead (sandbox copy, setup, checks) is not
  attributed to the model. Runs saved before v0.2 show `—` for this column.
- **Per-task statuses** are computed per `agent × task`: `improved`, `regressed`, `same`, `added`
  (only in the candidate) or `removed` (only in the base).
- **Costs** use an explicit model so unknown cost is never confused with zero. Each run, agent and
  compared side exposes `costAvailable`, `costCoverage` (`{ withCost, total, rate }`),
  `reportedCost` and `estimatedCost`; `totalCostUsd` is `reportedCost + estimatedCost` over trials
  that actually have cost, or `null` when no trial has cost. `reportedCost` sums values supplied by
  an adapter or provider, `estimatedCost` sums values EvalForge computes from token usage and
  configured `pricing`, and a real `costUsd: 0` is available cost (`$0.00`), not unknown. Console,
  JSON and HTML render unknown cost as `— (0/N)` and show coverage `N/M` trials with cost next to
  each total; a partial ratio means the total covers only those trials. `deltaCostUsd` is `null`
  when either side has no cost data. Runs saved before `costSource` existed treat a numeric
  `costUsd` as reported cost, so older OpenAI runs that estimated cost are counted as reported.
- `--json` prints the full `RunComparison` object (compatibility metadata, fingerprints, task changes,
  base/candidate metrics with cost coverage, every agent row and every task row) for dashboards or
  custom gates.
- `--fail-on-regression` exits with code `1` when any comparable task regressed **or** (only when
  the suite is compatible) the overall pass rate dropped. Use it in CI to stop a change that makes
  the suite worse. If the benchmark changed (`benchmarkChanged: true`) and no override is passed,
  the gate refuses to run and exits `1` with an explanatory error instead of declaring regressions
  across incompatible suites. Pass `--allow-incompatible-suites` to force an informational
  comparison: with that flag the gate only evaluates comparable (common, unmodified) tasks and
  ignores the overall pass-rate delta.

## Verifying tasks with `validate --verify`

Plain `evalforge validate` is static: config, files, repos and golden patches exist. `--verify` goes
one step further and proves each task is actually solvable:

```bash
evalforge validate --verify
```

For every task it:

1. copies the task repo into a throwaway sandbox,
2. runs the task's `setup` commands,
3. applies the `goldenPatch` with `git apply`,
4. runs every check.

A task passes verification only when the patch applies and all checks exit `0`. This catches stale
patches after refactors, checks that depend on missing setup, and tasks whose tests fail even with the
reference fix. The original repository is never modified. Verification is slower than a plain
validate because it copies each repo and runs the full check suite; run it before publishing a task
pack or changing checks in CI.

## What a v0.3 run stores

Runs saved by EvalForge v0.3 have `schemaVersion: 3` and a `manifest` that records what was
evaluated, where it ran and which agents participated. Runs saved by v0.2 (`schemaVersion: 2`) keep
loading with the fields they had, and v0.1 runs (`schemaVersion: 1`) have no manifest.

### `manifest`

```jsonc
{
  "configHash": "sha256 over config + resolved tasks",
  "suiteFingerprint": "sha256 over suite config, tasks and repo content",
  "environmentFingerprint": "sha256 over OS, Node, Git, EvalForge and lockfiles",
  "agentFingerprints": { "oracle": "sha256 ...", "openai": "sha256 ..." },
  "repos": [
    {
      "repo": "app",
      "repoRevision": "0123456789abcdef...",
      "dirty": false,
      "contentHash": "sha256 over effective sandbox content"
    }
  ],
  "environment": {
    "platform": "linux",
    "arch": "x64",
    "release": "6.8.0",
    "node": "v22.23.2",
    "git": "git version 2.54.0",
    "evalforge": "0.3.0",
    "lockfiles": [{ "path": "app/package-lock.json", "sha256": "sha256 ..." }]
  },
  "agents": {
    "openai": {
      "adapter": "openai",
      "provider": "openai-compatible",
      "model": "gpt-4o-mini",
      "command": null,
      "cliVersion": null,
      "adapterVersion": "0.3.0",
      "reportedModels": ["gpt-4o-mini-2024-07-18"],
      "modelFingerprints": ["fp_..."]
    }
  },
  "config": { "...": "effective config with secrets redacted" },
  "tasks": [
    {
      "id": "fix-slugify",
      "name": "slugify without leading or trailing dashes",
      "source": "tasks/fix-slugify.yaml",
      "repo": "app",
      "repoRevision": "0123456789abcdef...",
      "goldenPatch": "fix-slugify.patch",
      "goldenPatchHash": "sha256 ...",
      "prompt": "The repository in app/ ...",
      "setup": [],
      "checks": [{ "name": "tests", "command": "npm test" }],
      "protect": ["test"],
      "tags": ["sample", "bugfix"]
    }
  ]
}
```

- `suiteFingerprint` is a canonical (sorted keys and paths) SHA-256 over the suite configuration
  (`version`, `tasksDir`, `runsDir`, `defaults`, `sandbox`), the resolved tasks (including
  `goldenPatchHash`) and each repo's `repoRevision`, `dirty` and `contentHash`. It deliberately
  excludes agent configuration: changing only the model or an agent option keeps the same
  `suiteFingerprint`.
- `contentHash` hashes exactly the effective repo content a sandbox receives: the same exclusions
  (`.git`, `.evalforge`, `node_modules`, the project's `tasksDir`/`runsDir`, `sandbox.exclude`
  entries and secret `.env*` files except templates), regular files by mode and bytes, symlinks by
  their target without following them, and sorted paths. Tracked changes, untracked files and
  fixtures are included; `dirty` reflects git changes that survive those exclusions. Two runs on
  the same commit with different working tree state get different `suiteFingerprint`s.
- `environmentFingerprint` covers OS platform, architecture and release, Node.js, `git --version`,
  the EvalForge version and SHA-256 hashes of lockfiles detected at each repo root
  (`package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`,
  `requirements.txt`, `poetry.lock`, `Pipfile.lock`, `uv.lock`, `go.sum`, `Cargo.lock`,
  `Gemfile.lock`, `composer.lock`, `packages.lock.json`).
- `agentFingerprints[name]` is a SHA-256 per selected agent over its sanitized adapter config
  (provider, requested model, generation parameters such as `temperature`, `maxOutputTokens` and
  `maxSteps`, CLI command and arguments), the adapter version, `cliVersion`, and any
  `reportedModels` / `modelFingerprints` the provider reported during the run (for OpenAI-compatible
  servers, the response `model` and `system_fingerprint`). Changing an agent only changes its own
  fingerprint. `cliVersion` is `null` when the adapter cannot report a CLI version: built-in and
  HTTP adapters have none, and command agents are not executed at manifest time.
- `configHash` changes when the effective config or any resolved task changes, so two reports can
  be compared even if the task files were edited later.
- Secrets are never stored: only the `apiKeyEnv` variable name is kept, never its value. Header
  names matching sensitive patterns (`authorization`, `api-key`, `token`, `secret`, `cookie`,
  `session`), URL user info, sensitive URL query parameters, and command arguments whose flag ends
  in `api-key`, `token`, `secret`, `password`, `auth`, `cookie` or `session` are replaced with
  `[redacted]` in `config` and before hashing.
- `repoRevision` is the `HEAD` of the original repo (or `null` when it is not a git repository).
- The HTML report renders the manifest in a **Run manifest** panel: Config, Suite and Environment
  hashes, repositories with revision/dirty/content hash, environment and lockfile hashes, agents
  with their reported model metadata and a per-task definition with `goldenPatchHash`. `run --json`
  includes the full manifest; `evalforge runs` shows short Suite and Env fingerprints and
  `runs --json` exposes `suiteFingerprint`, `environmentFingerprint` and `agentFingerprints`.

### Resumable runs and checkpoints (v0.4+)

A run started with the CLI (or `checkpoint: true` in the API) persists an incremental
`checkpoint.json` in its run folder after every scored trial and only writes `run.json` once every
planned trial is complete; `--limit N` pauses after the next N open tasks and `--resume [runId]`
continues the same run. Paused runs are not listed by `runs --json`, `report` or `compare` (there is
no `run.json` yet), and `--resume` refuses to continue when `suiteFingerprint` changed. Completed
runs stay `schemaVersion: 3`: `resumedTimes`, `pause` and `deferredAttempts` are optional additions
that older tools ignore, and v1/v2/v3 runs keep loading, comparing and rendering unchanged. See the
README's [Long runs](https://github.com/Bytech-Technology/evalforge#long-runs-batches-resume-and-quota)
section for the full workflow.

### Full diffs

Each changed file in `trial.diff.files[]` can carry a unified `patch`. Patches are captured before
checks run, so generated artifacts are excluded, and they are truncated per file to keep reports
shareable:

- 24 KiB and 400 lines per file by default;
- `patchTruncated: true` and a `... [diff truncated: N more lines, M more bytes]` note when a patch is
  cut;
- binary files have stats but no patch.

The HTML report shows each file as a collapsible block with added/removed lines highlighted. Diffs,
transcripts and check output are escaped like any other dynamic value.

Runs saved before v0.3 still load: v0.2 runs (`schemaVersion: 2`) have `configHash`, `config` and
`tasks` but no fingerprints, and v0.1 runs (`schemaVersion: 1`) have no manifest at all. Reports omit
or show `—` for missing data; `runs --json` returns `null` for absent fingerprints and the `runs`
table prints `-`. `compare` marks fingerprint-less runs as `suiteCompatibility: "unknown"`: it still
lists task additions and removals when task definitions are available, and `benchmarkChanged`
becomes `true` only when those definitions actually changed.

## A CI gate with a stored baseline

The most useful CI setup keeps one known-good run as a baseline and compares every new run against it:

```yaml
name: evalforge
on: [pull_request]

jobs:
  benchmark:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci

      # 1. Prove every task is solvable (golden patch + checks) before spending tokens.
      - run: npx evalforge-cli validate --verify

      # 2. Run the suite. This saves the run under .evalforge/runs/<id>/.
      - run: npx evalforge-cli run -a my-agent -n 3 --json > run.json

      # 3. Compare against a baseline run committed in the repo (or downloaded as an artifact).
      - run: npx evalforge-cli compare baseline latest --fail-on-regression
```

Keep the baseline in `.evalforge/runs/` (or copy a saved `run.json` into that layout) and update it
deliberately when the task set or the expected agent changes. If a task definition, repository
content or suite config changes, the fingerprint mismatch makes `--fail-on-regression` exit `1` by
design: refresh the baseline, or run `compare` without the gate for an informational diff, or pass
`--allow-incompatible-suites` to gate only on tasks that are common and unmodified. For custom
thresholds, use the programmatic API instead of the CLI gate:

```ts
import { compareRuns } from "evalforge-cli";

const comparison = compareRuns(baseRun, candidateRun);
if (comparison.benchmarkChanged && comparison.suiteCompatibility !== "match") {
    console.error("Benchmark changed:", comparison.taskChanges);
    process.exit(1);
}
if (comparison.deltaPassRate < -0.05 || comparison.regressions.length > 0) {
    console.error("Benchmark regressed:", comparison.regressions);
    process.exit(1);
}
if (comparison.deltaCostUsd !== null && comparison.deltaCostUsd > 0.5) {
    console.error("Cost increased by", comparison.deltaCostUsd);
    process.exit(1);
}
```
