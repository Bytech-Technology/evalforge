# Comparing runs, verifying tasks and CI gates

EvalForge is useful for a single measurement, but its main value is comparing measurements:
the same tasks, the same checks, a different agent, prompt, model or commit. This guide covers the
tools built for that workflow.

## `evalforge compare`

```bash
evalforge compare <base> [candidate]
```

`candidate` defaults to the latest saved run. Both arguments are run ids (`latest` is accepted for
the candidate). The command prints an overall delta, a per-agent table and the tasks that regressed,
improved, were added or were removed.

```text
Compare 20261218-031634-bedb → 20261218-041522-7ac1
Overall  66.7% (2/3) → 75.0% (3/4)  +8.3 pts  ·  duration 5.0s → 4.0s (-1.0s)  ·  cost $0.03 → $0.03 (-$0.0040)

Agent       Base pass  Candidate pass     Δ pass  Avg agent time  Δ agent time    Δ cost
-------  ------------  --------------  ---------  --------------  ------------  --------
agent-a   50.0% (1/2)    100.0% (2/2)  +50.0 pts     1.5s → 1.0s        -500ms  -$0.0050
agent-b  100.0% (1/1)     50.0% (1/2)  -50.0 pts   500ms → 500ms           0ms  +$0.0010

Regressions
  agent-b · task-1: 100.0% (1/1) → 0.0% (0/1)
Improvements
  agent-a · task-2: 0.0% (0/1) → 100.0% (1/1)
Added: agent-b · task-3
```

Details:

- **Overall pass rate** is `passed trials / total trials` across both runs, so comparing runs with
  different agents or task filters changes the denominator. Keep the filters identical when the
  number has to be comparable.
- **Avg agent time** uses `timings.agentMs`, so harness overhead (sandbox copy, setup, checks) is not
  attributed to the model. Runs saved before v0.2 show `—` for this column.
- **Per-task statuses** are computed per `agent × task`: `improved`, `regressed`, `same`, `added`
  (only in the candidate) or `removed` (only in the base).
- `--json` prints the full `RunComparison` object (base/candidate metrics, every agent row and every
  task row) for dashboards or custom gates.
- `--fail-on-regression` exits with code `1` when any task regressed **or** the overall pass rate
  dropped. Use it in CI to stop a change that makes the suite worse.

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

## What a v0.2 run stores

Runs saved by EvalForge v0.2 have `schemaVersion: 2` and add two things that make a run auditable on
its own:

### `manifest`

```jsonc
{
  "configHash": "sha256 over config + resolved tasks",
  "config": { "...": "effective config with auth header values redacted" },
  "tasks": [
    {
      "id": "fix-slugify",
      "name": "slugify without leading or trailing dashes",
      "source": "tasks/fix-slugify.yaml",
      "repo": "app",
      "repoRevision": "0123456789abcdef...",
      "goldenPatch": "fix-slugify.patch",
      "prompt": "The repository in app/ ...",
      "setup": [],
      "checks": [{ "name": "tests", "command": "npm test" }],
      "protect": ["test"],
      "tags": ["sample", "bugfix"]
    }
  ]
}
```

- `configHash` changes when the effective config or any resolved task changes, so two reports can be
  compared even if the task files were edited later.
- `repoRevision` is the `HEAD` of the original repo (or `null` when it is not a git repository).
- Header values whose names look sensitive (`authorization`, `api-key`, `token`, `secret`, `cookie`,
  `session`) are replaced with `[redacted]`; API keys from `apiKeyEnv` are never stored.
- The HTML report renders the manifest in a **Run manifest** panel, with the prompt, setup commands,
  checks and protected paths for each task.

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

Runs saved before v0.2 (`schemaVersion: 1`) still load: they simply have no `timings`, `manifest` or
patch hunks, and the report renders `—` and omits those panels.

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
deliberately when the task set or the expected agent changes. For custom thresholds, use the
programmatic API instead of the CLI gate:

```ts
import { compareRuns } from "evalforge-cli";

const comparison = compareRuns(baseRun, candidateRun);
if (comparison.deltaPassRate < -0.05 || comparison.regressions.length > 0) {
    console.error("Benchmark regressed:", comparison.regressions);
    process.exit(1);
}
```
