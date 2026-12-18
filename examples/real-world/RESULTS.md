# Real-world results

Actual EvalForge runs against the three tasks in this directory (public snapshots at HEAD, `timeoutSec: 300` per task, 1 trial per task, concurrency 2). No numbers below are hand-authored estimates: every row comes from a saved run's `run.json` in `.evalforge/runs/` and a self-contained `report.html`.

Environment: Windows 11, Node.js 22.23.2, git 2.54.0, EvalForge 0.1.0, OpenCode CLI 2.3.0. Both real agents used the `command` adapter with the free `opencode` provider models:

- `opencode-deepseek` → `opencode run --auto --model opencode/deepseek-v4.1-flash-free "{prompt}"`
- `opencode-big-pickle` → `opencode run --auto --model opencode/big-pickle "{prompt}"`

The `command` adapter does not expose token usage or cost, so those columns show `—`.

## Headline

| Run | Saved run id | Agent | Passed | Pass rate | Avg trial time | Errors |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `20261218-031441-e14e` | `oracle` | 3/3 | 100% | 35.5s | 0 |
| 1 | `20261218-031441-e14e` | `noop` | 0/3 | 0% | 34.2s | 0 |
| 2 | `20261218-031634-bedb` | `opencode-deepseek` | 3/3 | 100% | 1m 48s | 0 |
| 3 | `20261218-031937-a063` | `opencode-big-pickle` | 3/3 | 100% | 3m 30s | 0 |

- **The suite is healthy.** `oracle` passes every task with its golden patch (including the 9 build assertions, the jsdom UI checks and the HTTP route checks) and `noop` fails every task on its untouched repository.
- **Both real agents solve all three tasks, at different speeds.** Deepseek is about twice as fast on average (1m 48s vs 3m 30s). Its diff is smaller on `toolsbox-accent-search` (+37/-14 vs +169/-116); on `ml-build-guards` both are comparable (+119/-27 for deepseek vs +101/-18 plus a leftover scratch file for big-pickle), and both make the same +1/-1 fix on `toolsbox-tool-routes`.
- **Scratch files show up in the diff.** `big-pickle` left a one-line `tmp_bad.json` in the sandbox after testing `config.json` validation, so the `ml-build-guards` diff reports 2 changed files (`scripts/build.js` + `tmp_bad.json`). The checks still pass, but a reviewer sees the leftover immediately in the report.
- **Checks are protected.** Neither agent's final diff contains `tests/` or `data/tools.json`; those paths are restored from the baseline before grading.

## Per-task breakdown

| Task | Agent | Result | Trial time | Diff | Check output |
| --- | --- | --- | --- | --- | --- |
| `ml-build-guards` | `oracle` | PASS | 7.0s | +76/-5, 1 file | 9 passed, 0 failed |
| | `noop` | FAIL | 7.3s | +0/-0 | 3 passed, 6 failed |
| | `opencode-deepseek` | PASS | 1m 47s | +119/-27, `scripts/build.js` | 9 passed, 0 failed |
| | `opencode-big-pickle` | PASS | 4m 18s | +101/-18, `scripts/build.js` + `tmp_bad.json` | 9 passed, 0 failed |
| `toolsbox-accent-search` | `oracle` | PASS | 49.6s | +34/-11, 7 files | 2 passed, 0 failed |
| | `noop` | FAIL | 47.9s | +0/-0 | 0 passed, 2 failed |
| | `opencode-deepseek` | PASS | 2m 27s | +37/-14, 6 files | 2 passed, 0 failed |
| | `opencode-big-pickle` | PASS | 4m 09s | +169/-116, 6 files | 2 passed, 0 failed |
| `toolsbox-tool-routes` | `oracle` | PASS | 49.8s | +1/-1, `routes/routes.js` | 3 passed, 0 failed |
| | `noop` | FAIL | 47.5s | +0/-0 | 2 passed, 1 failed |
| | `opencode-deepseek` | PASS | 1m 09s | +1/-1, `routes/routes.js` | 3 passed, 0 failed |
| | `opencode-big-pickle` | PASS | 2m 04s | +1/-1, `routes/routes.js` | 3 passed, 0 failed |

Trial times include sandbox creation, `npm ci` setup for the two ToolBox tasks (about 20–30s), the agent run, `protect`, checks and diff. The `toolsbox-accent-search` solutions also fixed the one-line `routes/routes.js` bug discovered while exercising the app; the check only grades search behavior.

## Timeout sensitivity

Timeout handling was observed in real runs, too. Earlier runs of the same tasks used tighter per-task limits (120s for `ml-build-guards`, 180s for the ToolBox tasks):

- `opencode-deepseek` still passed both (trial times 1m 33s and 2m 00s).
- `opencode-big-pickle` hit the limit on both: the agent command was killed at the 120s cap on `ml-build-guards` (trial time 2m 05s including setup) and at the 180s cap on `toolsbox-accent-search` (trial time 3m 37s including setup), even though it had already written substantial diffs. Those trials are recorded as `timeout` failures with the reason `Command timed out after 2m 00s.` / `3m 00s.`.

That is why the committed example uses `timeoutSec: 300`: at 250–260s the slower agent finishes the two larger tasks, and the remaining difference shows up as latency instead of a hard timeout. Both behaviors are useful signals — a benchmark with an unrealistically tight budget measures timeout handling, not coding ability.

## Reproduce

```bash
cd examples/real-world
node ../../dist/cli.js validate
node ../../dist/cli.js run -a oracle -a noop
node ../../dist/cli.js run -a opencode-deepseek
node ../../dist/cli.js run -a opencode-big-pickle
```

The HTML reports for the runs above can be regenerated from the saved run JSON (local `.evalforge/` is gitignored):

```bash
node ../../dist/cli.js report 20261218-031634-bedb
node ../../dist/cli.js report 20261218-031937-a063
```

Each report is a single self-contained HTML file with the leaderboard, trial diffs, transcripts and check output. Results will vary with model updates and machine speed; the point of the example is that every claim here is auditable from the saved run.
