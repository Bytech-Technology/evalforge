# Real-world results

Actual EvalForge runs against the three tasks in this directory (public snapshots at HEAD, `timeoutSec: 300` per task, 1 trial per task, concurrency 2). No numbers below are hand-authored estimates: every row comes from a saved run's `run.json` in `.evalforge/runs/` and a self-contained `report.html`.

Environment: Windows 11, Node.js 22.23.2, git 2.54.0, EvalForge 0.2.0 (run schema v2, per-phase timings, manifest), OpenCode CLI 2.3.0. Both real agents used the `command` adapter with the free `opencode` provider models:

- `opencode-deepseek` → `opencode run --auto --model opencode/deepseek-v4.1-flash-free "{prompt}"`
- `opencode-big-pickle` → `opencode run --auto --model opencode/big-pickle "{prompt}"`

The `command` adapter does not expose token usage or cost, so those columns show `—`. All three runs below recorded the same manifest `configHash` (`26aac386b707…`), so the oracle/noop sanity run and both agent runs used identical task and configuration definitions.

Before spending agent time, `validate --verify` applied each `goldenPatch` and ran its checks in a fresh sandbox: `ml-build-guards` verified in 3.7s, `toolsbox-accent-search` in 31.3s and `toolsbox-tool-routes` in 21.9s.

## Headline

| Run | Saved run id | Agent | Passed | Pass rate | Avg trial time | Avg agent time | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `20261218-212652-f0f1` | `oracle` | 3/3 | 100% | 32.5s | 239ms | 0 |
| 1 | `20261218-212652-f0f1` | `noop` | 0/3 | 0% | 32.3s | 0ms | 0 |
| 2 | `20261218-212845-1ecb` | `opencode-deepseek` | 3/3 | 100% | 1m 38s | 1m 12s | 0 |
| 3 | `20261218-213119-448c` | `opencode-big-pickle` | 3/3 | 100% | 2m 24s | 1m 58s | 0 |

Run wall-clock times (2 trials in parallel): 1m 41s for oracle + noop, 2m 33s for deepseek, 3m 59s for big-pickle.

- **The suite is healthy.** `oracle` passes every task with its golden patch (including the 9 build assertions, the jsdom UI checks and the HTTP route checks) and `noop` fails every task on its untouched repository (3 of 9 build assertions pass, 0 of 2 search checks, 2 of 3 route checks).
- **Both real agents solve all three tasks; deepseek is faster.** Deepseek averages 1m 38s per trial with 1m 12s of agent time, big-pickle 2m 24s with 1m 58s of agent time. The gap is consistent on every task (42–52s per trial) and comes entirely from model time: sandbox creation, setup, protect and checks take roughly the same time for both.
- **Diffs differ in size but both stay in scope.** On `toolsbox-accent-search`, deepseek changed 6 files (`+47/-14`, including `routes/routes.js`) and big-pickle changed 5 files (`+51/-17`). Note `toolsbox-accent-search`'s check only grades search behavior. On `toolsbox-tool-routes` both made the same `+1/-1` fix in `routes/routes.js`.
- **No leftover scratch files this time.** In an earlier 0.1.0 run `big-pickle` left a `tmp_bad.json` in the `ml-build-guards` sandbox; in this run both agents left only the target file (`scripts/build.js`) and every trial's diff is limited to source files.
- **Diffs reveal what checks don't.** `big-pickle`'s rewrite of `scripts/build.js` introduced three U+FFFD replacement characters in accented comments (`ML Obras … Build est…tico`). All 9 assertions still pass because those lines are comments; the report's syntax-highlighted patch shows the damage. `deepseek`'s patches have no encoding damage.
- **Checks are protected.** Neither agent's final diff contains `tests/` or `data/tools.json`; those paths are restored from the baseline before grading.

## Per-task breakdown

| Task | Agent | Result | Trial time | Agent time | Diff | Check output |
| --- | --- | --- | --- | --- | --- | --- |
| `ml-build-guards` | `oracle` | PASS | 5.3s | 190ms | +76/-5, 1 file | 9 passed, 0 failed |
| | `noop` | FAIL | 5.4s | 0ms | +0/-0 | 3 passed, 6 failed |
| | `opencode-deepseek` | PASS | 1m 22s | 1m 16s | +134/-24, `scripts/build.js` | 9 passed, 0 failed |
| | `opencode-big-pickle` | PASS | 2m 06s | 2m 00s | +89/-9, `scripts/build.js` | 9 passed, 0 failed |
| `toolsbox-accent-search` | `oracle` | PASS | 46.8s | 194ms | +34/-11, 7 files | 2 passed, 0 failed |
| | `noop` | FAIL | 46.3s | 0ms | +0/-0 | 0 passed, 2 failed |
| | `opencode-deepseek` | PASS | 2m 21s | 1m 41s | +47/-14, 6 files | 2 passed, 0 failed |
| | `opencode-big-pickle` | PASS | 3m 13s | 2m 30s | +51/-17, 5 files | 2 passed, 0 failed |
| `toolsbox-tool-routes` | `oracle` | PASS | 45.3s | 332ms | +1/-1, `routes/routes.js` | 3 passed, 0 failed |
| | `noop` | FAIL | 45.2s | 0ms | +0/-0 | 2 passed, 1 failed |
| | `opencode-deepseek` | PASS | 1m 11s | 37.5s | +1/-1, `routes/routes.js` | 3 passed, 0 failed |
| | `opencode-big-pickle` | PASS | 1m 53s | 1m 24s | +1/-1, `routes/routes.js` | 3 passed, 0 failed |

Trial times include sandbox creation, `npm ci` setup for the two ToolBox tasks, the agent run, `protect`, checks and diff.

## Phase timings (v0.2.0)

EvalForge 0.2.0 records the time spent in each phase of every trial. Averages per agent across its three trials:

| Agent | Sandbox | Setup (`npm ci`) | Agent | Protect | Checks | Diff |
| --- | --- | --- | --- | --- | --- | --- |
| `oracle` | 1486ms | 26.1s | 239ms | 605ms | 3.5s | 479ms |
| `noop` | 1380ms | 26.3s | 0ms | 663ms | 3.6s | 346ms |
| `opencode-deepseek` | 1605ms | 21.0s | 1m 12s | 639ms | 2.9s | 277ms |
| `opencode-big-pickle` | 2500ms | 18.4s | 1m 58s | 534ms | 4.5s | 271ms |

`Setup` is 0 for `ml-build-guards` and 19–41s per ToolBox trial (the budget covers `npm ci` for the whole app, including jsdom); it dominates the oracle/noop runs and is why the reference agents take ~32s per trial. In real agent runs, model time dominates instead. Sandbox creation, `protect` and diff stay under 3s even on the ToolBox repository. The "Where the time went" panel in each 0.2.0 HTML report renders the same numbers per trial.

## Timeout sensitivity

Timeout handling was observed in real runs, too. Earlier runs of the same tasks used tighter per-task limits (120s for `ml-build-guards`, 180s for the ToolBox tasks):

- `opencode-deepseek` still passed both (trial times 1m 33s and 2m 00s).
- `opencode-big-pickle` hit the limit on both: the agent command was killed at the 120s cap on `ml-build-guards` (trial time 2m 05s including setup) and at the 180s cap on `toolsbox-accent-search` (trial time 3m 37s including setup), even though it had already written substantial diffs. Those trials are recorded as `timeout` failures with the reason `Command timed out after 2m 00s.` / `3m 00s.`.

That is why the committed example uses `timeoutSec: 300`: at 250–260s the slower agent finishes the two larger tasks, and the remaining difference shows up as latency instead of a hard timeout. Both behaviors are useful signals — a benchmark with an unrealistically tight budget measures timeout handling, not coding ability.

## Reproduce

```bash
cd examples/real-world
node ../../dist/cli.js validate --verify
node ../../dist/cli.js run -a oracle -a noop
node ../../dist/cli.js run -a opencode-deepseek
node ../../dist/cli.js run -a opencode-big-pickle
```

The HTML reports for the runs above can be regenerated from the saved run JSON (local `.evalforge/` is gitignored):

```bash
node ../../dist/cli.js report 20261218-212652-f0f1
node ../../dist/cli.js report 20261218-212845-1ecb
node ../../dist/cli.js report 20261218-213119-448c
```

Each report is a single self-contained HTML file with the leaderboard, phase timing overview, per-agent trial blocks, full per-file diffs, transcripts and check output. Results will vary with model updates and machine speed; the point of the example is that every claim here is auditable from the saved run.
