# Changelog

All notable changes to EvalForge are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/).

## 0.4.0 - 2026-12-30

Resumable batch runs and a quota/rate-limit policy (P2-E), born from running a 300-trial benchmark against free-tier agents: a monolithic run did not survive rate limits and lost every completed trial when the quota ran out.

### Added

- **Incremental checkpoints and `--resume [runId]`**: with saving enabled (the default), `evalforge run` persists `<runsDir>/<runId>/checkpoint.json` atomically and serially after every scored trial (plan, manifest, completed results, deferred attempts, active time, pause info). `run.json` and `report.html` are only written once every planned trial has a scored result; then the checkpoint is removed. `evalforge run --resume [runId]` continues the same run (same id, plan, `startedAt` and manifest), skips completed trials, merges results in the original task → agent → trial order and keeps a single `run.json` + `report.html`. Without an id it picks the most recent run with a valid checkpoint. `resumedTimes` counts resumes and `durationMs` is the active running time across invocations (pauses between them are excluded).
- **`--limit <count>` batches**: processes only the next N tasks of the plan that still have pending trials and pauses with a resumable checkpoint (works together with `--resume`). Incomplete runs are listed under the `runs` table (completed trials, agents, pause reason); `runs --json`, `report`, `compare` and `listRuns` keep ignoring folders without `run.json`.
- **Integrity checks on resume**: the suite manifest is rebuilt and resuming is refused with a clear error when `suiteFingerprint` changed (task definitions, prompts, checks, patches or repository content), when a planned task or agent no longer exists, when the checkpoint is corrupt, or when the run already has a `run.json`. `--resume` cannot be combined with `-a`, `-t`, `--tag`, `-n` or `--no-save` (the saved plan decides what runs); changing agent settings such as `quota` does not block it.
- **Exit code `3` for incomplete runs**: the CLI exits `3` when a run pauses because of `--limit` or a quota policy, prints how to resume (`evalforge run --resume <runId>`) and does not write `run.json`/`report.html` while paused (`--report` is ignored until completion). With `--json` it prints the partial `RunResult`, which now carries an optional `pause` object (`reason: "quota" | "limit"`, `agent`, `mode`, `waitBudgetExhausted`, `message`, `completedTrials`, `totalTrials`, `remainingTrials`, `deferredTrials`).
- **Quota/rate-limit policy per agent (all adapters)**: optional `quota` block with `pattern` (regex; default `DEFAULT_QUOTA_PATTERN` recognizes free usage limits, quota, rate limits, `429` and too-many-requests), `flags` (default `"i"`), `mode: "stop" | "wait"` (default `stop`), `cooldownSec` (default `60`), optional `maxWaitSec` and optional `probe` (`command`, `args`, `timeoutSec`, exit `0` = recovered). Invalid regexes/flags and a zero-cooldown `wait` policy without `probe` or `maxWaitSec` are rejected by validation.
- **Deferred attempts instead of FALSE failures**: when a failed (`error`) agent outcome matches the policy, the trial is not graded (no protect/diff/checks) and gets `status: "deferred"`. Deferred attempts are never counted as failures and are excluded from pass rate, pass@k, cost, coverage, tokens and error counts; they are kept as history in the optional `deferredAttempts` field and retried on resume (or automatically in `wait` mode). `stop` mode pauses the run (exit `3`); `wait` mode takes a per-agent FIFO lock, sleeps `cooldownSec`, runs the probe and retries the same trial, pausing when `maxWaitSec` is exhausted.
- **Command adapter output tail and head+tail truncation**: failed and timed-out outcomes keep the last 500 characters of stderr/stdout in `agentOutcome.outputTail` and append them to `error` as `Output tail:`; long transcripts are truncated keeping the head (25%) and the tail (75%), so a quota message at the end of a large log is still detected.
- **Console, report and API**: `DEFERRED` badge in trial lines; deferred attempts excluded from the console leaderboard and summary (which now notes `N deferred attempt(s) (not scored)`); the HTML report shows a **Deferred attempts** panel, a `DEFERRED` pill, a `Deferred` status filter and the resume count, and excludes deferred attempts from every metric; new runner events `trial:deferred`, `quota:wait`, `quota:retry`, `run:paused` and `run:start` fields `resumed`/`completedTrials`.
- **Programmatic API**: `RunSuiteOptions` adds `checkpoint`, `resumeRunId` and `limitTasks` (opt-in; direct callers keep the in-memory behaviour). New exports: `checkpointPath`, `writeCheckpoint`, `loadCheckpoint`, `deleteCheckpoint`, `listResumableRuns`, `getLatestResumableRun`, `isDeferredTrial`, `compileQuotaPattern`, `findQuotaMatch`, `quotaOutputText`, `runQuotaProbe`, `quotaPolicySchema`, `quotaProbeSchema`, `DEFAULT_QUOTA_PATTERN`, and the types `RunCheckpoint`, `RunPlan`, `RunPauseInfo`, `RunPauseReason`, `ResumableRunInfo`, `QuotaPolicyConfig`, `QuotaProbeConfig`, `QuotaMatch`, `QuotaProbeResult`.

### Changed

- `TrialResult.status` is now `"passed" | "failed" | "deferred"`; v1/v2/v3 runs without the field keep loading (their `status` is inferred from `passed` when needed, and `isDeferredTrial` only checks for `"deferred"`).
- Completed runs keep `schemaVersion: 3`; `deferredAttempts`, `resumedTimes` and `pause` are optional, so existing runs, reports and comparisons are unaffected. Deferred attempts are excluded from `compare` metrics, agent rows and task rollups.
- `runSuite` only invokes `onTrialDone` for scored trials (never for deferred attempts).
- Version 0.4.0 in `package.json` and CLI `--version`.

### Tests

- New `tests/quota.test.ts` (policy schema defaults, invalid regex/flags/modes, zero-cooldown wait guard, quota matching on error/tail/transcript, probe exit codes and timeouts) and `tests/resume.test.ts` (checkpoint round-trip and listing, `--limit` batches, resume integrity, quota `stop` and `wait` with probe, `maxWaitSec` exhaustion, deferred attempts excluded from metrics, retries and history).
- Extended `tests/config.test.ts`, `tests/storage.test.ts`, `tests/adapters.test.ts` (output tail, head+tail transcript), `tests/stats.test.ts`, `tests/compare.test.ts`, `tests/report.test.ts` and `tests/cli.test.ts` (exit code `3`, `--limit`, `--resume`, paused JSON, quota pause and resume, single `run.json`/`report.html`).

### Documentation

- README (English and Spanish): new **Long runs: batches, resume and quota** section, **Quota and rate-limit policy** agent reference, CLI options and exit codes, checkpoint folder layout, deferred attempts in reports, programmatic API options and exports, limitations.
- `docs/adapters.md`: `outputTail` and head+tail truncation in the `command` adapter, plus a **Rate limits and quota pauses** section with an OpenCode free-tier example. `docs/comparing-runs.md`: deferred attempts are never compared, resumable runs and checkpoints.

## 0.3.0 - 2026-12-21

Reproducibility, suite-aware comparison and a gated publish pipeline.

### Security

- **File-tool symlink hardening (P1-A)**: `write_file` now rejects symbolic links as write targets — dangling, internal or external — using `lstat` before opening, and uses `O_NOFOLLOW` where available (POSIX). Dangling intermediate directory symlinks are rejected before creating directories. Covered by tests for dangling file/directory symlinks, internal symlinks, external symlinks and link deletion.

### Added

- **Suite-compatible comparison (P1-C)**: `compareRuns` / `evalforge compare` now check `suiteFingerprint` before comparing. Matching fingerprints allow a direct comparison; differing fingerprints set `benchmarkChanged: true`, print a **Benchmark changed** warning with both short fingerprints, label the overall delta as not comparable, list added/removed/modified tasks (`taskChanges`, with changed fields such as `prompt`, `checks`, `setup`, `repoRevision` or `goldenPatch`) and restrict per-task rows, regressions and improvements to common unmodified tasks. Runs without fingerprints are `suiteCompatibility: "unknown"` with an unverified-suite warning; task additions/removals are still detected from available manifests. `--fail-on-regression` refuses to gate across a changed suite (exit `1`) unless `--allow-incompatible-suites` is passed, in which case the gate evaluates only comparable tasks and ignores the overall pass-rate delta.
- **Explicit cost semantics (P1-C)**: cost types (`CostSummary`, `CostCoverage`, `CostSource`) and `AgentOutcome.costSource` distinguish `reportedCost` from `estimatedCost` (OpenAI pricing), expose `costAvailable` and `costCoverage` (`withCost`/`total`/`rate`), and never sum unknown costs as zero. `totalCostUsd` is `null` when no trial has cost and otherwise covers only trials with cost. A real `costUsd: 0` renders as `$0.00 (N/N)` while unknown renders as `— (0/N)` in console, JSON and HTML reports; partial coverage shows the ratio next to the total (`N/M trials with cost`). The cost model is shared by `summarizeResults`, `listRuns`/`runs --json`, `buildConsoleLeaderboard`, `formatRunSummary`, HTML reports, `compareRuns` and `formatComparison` (new `Cost coverage` column and nullable cost delta). New exports: `summarizeCost`, `trialCost`, `formatCostValue`, `formatCostCoverage`.
- **Reproducibility fingerprints (P1-B)**: new runs are `schemaVersion: 3` and their manifest adds `suiteFingerprint`, `environmentFingerprint`, per-agent `agentFingerprints`, per-repo content hashes (`repos[]`), environment details (`environment`) and sanitized agent metadata (`agents`). The suite fingerprint covers the effective repo content copied to the sandbox (tracked changes, untracked files, fixtures, symlink targets without following, same exclusions as the sandbox), base commit, dirty indicator, resolved tasks, `goldenPatchHash` and suite config, while excluding agent configuration. The environment fingerprint covers OS/arch/release, Node.js, Git, EvalForge version and detected lockfile hashes. Agent fingerprints cover provider, requested model, adapter/config generation parameters, sanitized configuration, adapter version, `cliVersion`, and provider-reported model fingerprints (`model`/`system_fingerprint` on OpenAI-compatible responses). Secrets in headers, URL user info/query parameters and sensitive command arguments are redacted. `run --json` includes the fingerprints, the HTML report shows them in the **Run manifest** panel, and `runs` / `runs --json` expose suite, environment and agent fingerprints. Runs saved by v0.1/v0.2 keep loading and rendering.

### Tooling

- **Publish gate (P2-D)**: `prepublishOnly` now runs `lint`, `typecheck`, `test:coverage` (enforced thresholds), `build` and the tarball smoke test, so `npm publish` cannot complete when any check fails. The `Publish` workflow delegates to that gate after `npm ci`.
- **Tarball smoke test (P2-D)**: `npm run smoke:pack` (`scripts/smoke-pack.ts`) builds and packs the tarball into a throwaway directory, asserts that only runtime files are shipped (every `src/` module has its `dist/` `.js` and `.d.ts`; no `src/`, tests, scripts, CI config, `.evalforge/` or `docs/backlog.md`), installs the tarball in a clean consumer project and exercises `--version`, `init`, `validate --verify`, `run` (oracle + noop), `runs`, `compare`, `report` and the programmatic API. The CI `package` job runs the same script on Linux and Windows, replacing the inline bash smoke test.
- **Tarball contents**: the internal `docs/backlog.md` is excluded from the published package through the `files` field in `package.json`.
- **Test reliability**: the end-to-end CLI workflow test timeout was raised from 120s to 240s; it runs about twenty child processes and could exceed 120s on slower Windows machines when the publish gate runs the full coverage suite.
- **Version 0.3.0** in `package.json`, CLI `--version`, HTML reports and the environment fingerprint.

## 0.2.0 - 2026-12-18

Measurement, auditability and comparison release.

### Added

- **Per-phase timings**: every trial records `timings` (`sandboxMs`, `setupMs`, `agentMs`, `protectMs`, `diffMs`, `checksMs`). The console leaderboard and HTML report separate **Agent time** from **Total time**, and trial details show timing chips plus a stacked bar. Runs saved before 0.2 still load and render `—`.
- **Live progress**: a TTY gets a redrawn line with active trials and their current phase (with a clock); pipes and CI get one `START` line per trial. `--quiet` hides progress without hiding results.
- **Full diffs**: `trial.diff.files[].patch` stores a unified diff per changed file (24 KiB / 400 lines per file, with `patchTruncated` and a truncation note). The HTML report renders collapsible, syntax-highlighted patches.
- **Run manifest**: v0.2 runs are `schemaVersion: 2` and include `manifest` with the effective config (sensitive header values redacted), a `configHash` over config plus resolved tasks, and each task's prompt, setup, checks, protect paths, tags, golden patch and original repo revision. The report renders it as a **Run manifest** panel.
- **`validate --verify`**: copies each repo to a throwaway sandbox, runs setup, applies the golden patch and runs every check, proving tasks are solvable without touching the original repositories.
- **`compare <base> [candidate]`**: overall deltas, per-agent table and per-task regressions/improvements/added/removed. Supports `--json` and `--fail-on-regression` for CI gates.
- **`npm run bench`** (`scripts/bench.ts`): synthetic benchmark for sandbox creation, protected-path restore and diff.
- **Docs**: `docs/performance.md` (measured before/after numbers) and `docs/comparing-runs.md` (comparison, verification, manifest, CI example).

### Security

- **File-tool symlink hardening**: `read_file`, `list_files` and `write_file` now resolve existing targets with `realpath` and refuse anything pointing outside the sandbox (for example a symlinked file read or overwritten via `write_file`). Directory creation validates the nearest existing ancestor before calling `mkdir`, so a symlinked directory cannot cause directories to be created outside the workspace. `delete_file` removes the link itself and never writes through it. Covered by new tests in `tests/fs-tools.test.ts`.

### Tooling

- **Version 0.2.0** in `package.json`, CLI `--version` and reports.
- **Lint**: `npm run lint` runs `oxlint --deny-warnings` over `src`, `tests` and `scripts`.
- **Coverage**: `npm run test:coverage` uses `@vitest/coverage-v8` with enforced thresholds (88% statements/lines, 74% branches, 90% functions; `src/cli.ts` is excluded because it is exercised in child processes).
- **Publish safety**: `prepack` rebuilds `dist/`; `prepublishOnly` runs lint, build and typecheck.
- **CI**: lint and coverage steps in the test matrix; the packed-tarball smoke test now exercises `validate --verify`, saved v2 runs, `compare`, `report` and the programmatic API from a clean consumer project.
- **Supply chain**: CodeQL workflow for JavaScript/TypeScript and weekly Dependabot updates for npm and GitHub Actions.

### Documentation

- **README redesign** (English and Spanish): centered hero with tagline and badges, runnable quick start up front, collapsible table of contents, horizontal rule between sections, and refreshed wording for the v0.2 report, comparison and verification features.
- **Real-world evidence**: `examples/real-world/RESULTS.md` and both READMEs updated with fresh 0.2.0 runs (identical manifest `configHash`, saved run ids, per-agent averages and per-phase timing breakdowns).

### Changed

- **Costs in summaries and reports**: `RunSummary`, `AgentSummary`, `SavedRunInfo`, `CompareMetrics` and `AgentSideMetrics` now carry `costAvailable`, `costCoverage`, `reportedCost` and `estimatedCost`, and `totalCostUsd` is nullable instead of `0` when unknown. Console cost cells, `runs` table cells, the HTML report overview/leaderboard/trials and `compare` cost columns show coverage and use `—` for unknown costs.
- **Diff before checks**: trials now run `agent → protect → diff → checks`, so files generated by checks (`dist/`, `coverage/`, logs) are no longer attributed to the agent.
- **Sandbox performance**: git baseline setup writes `.git/config` directly instead of spawning `git config` seven times, and protected-path restore uses three batched git calls instead of three per path (about 2x faster in the benchmark), with a per-path fallback when a protected path is new.
- **Reports**: leaderboard gains Agent/Total time columns; trial evidence adds per-phase timings, unified diff patches and the manifest; legacy runs keep working.
- **Report redesign**: dark and light themes (follows `prefers-color-scheme`, toggle stored in `localStorage`), an aggregate "Where the time went" phase bar, a sticky trial toolbar (search across tasks/paths/checks/transcripts, status/agent/task filters, expand/collapse all, `/` shortcut), themed variables across all panels, focus-visible rings, reduced-motion handling and print styles. The report now carries two inline blocks: the JSON data island and a small enhancement script; both stay self-contained with no external requests.

## 0.1.0 - 2026-12-18

First public release.

### Added

- **CLI** (`evalforge`): `init [dir]`, `validate`, `run`, `runs` and `report [runId]`, with colored progress output, ASCII leaderboard and JSON output modes (`run --json`, `runs --json`).
- **Sample project** from `evalforge init`: a small buggy Node.js package, a task with `protect` and a golden patch, and the `oracle`/`noop` agents. Runs without API keys.
- **Agent adapters**
  - `openai`: OpenAI-compatible chat completions tool loop with sandboxed `list_files`, `read_file`, `write_file` and `delete_file` tools; token usage and optional cost estimation from per-million pricing; per-trial deadlines and `maxSteps`.
  - `command`: run any CLI agent inside the sandbox with placeholder args (`{prompt}`, `{workdir}`, `{taskId}`, `{trial}`), `EVALFORGE_*` environment variables, captured transcript and process-tree kill on timeout; works with Windows `.cmd`/`.bat` shims.
  - `oracle`: applies the task's golden patch with `git apply`.
  - `noop`: leaves the workspace untouched.
- **Sandboxed execution**: per-trial temporary copy with fresh git baseline; excludes `.git`, `.evalforge`, `node_modules`, task/run directories, `sandbox.exclude` paths and secret `.env*` files; optional `node_modules` symlink.
- **Grading**: executable checks with per-check timeouts and captured output; `protect` pathspecs restored from the baseline commit before checks and diff; final diff stats against the baseline.
- **Metrics**: pass rate, average duration, tokens, estimated cost, error counts, and the unbiased **pass@k** estimator (`passAtK`, `computePassAtK`) surfaced in the JSON summary, console output and HTML report.
- **Reports**: self-contained, dependency-free `report.html` with a run overview, ranked leaderboard with per-task badges, pass@k panel, task coverage and collapsible trial evidence (checks, diff, transcript); all dynamic text escaped and run JSON embedded safely.
- **Run storage**: atomic JSON runs under `runsDir/<runId>/`, validated run ids, newest-first listing, corrupt entries ignored, `report` regeneration for any saved run.
- **Validation**: Zod schemas with defaults for config, tasks and agents; clear errors for invalid YAML, schema violations, duplicate task ids, missing repositories and missing golden patches; path-safety validation for `protect` pathspecs.
- **Programmatic API**: public exports for loading projects, running suites, computing stats, sandbox primitives, storage, reporting, adapter factory and schemas, with TypeScript declarations.
- **Tests** (Vitest): 73 tests covering file tools and path escapes, adapter contracts (mock chat completions server), config/task validation, pass@k, storage, HTML report escaping and data island, console rendering, sandbox restore/diff, anti-cheat end-to-end runs and the full CLI workflow.
- **Real-world example** (`examples/real-world/`): three tasks built from the committed public state of [ML_website](https://github.com/Bytech-Technology/ML_website) and [toolBox](https://github.com/Bytech-Technology/toolBox), with golden patches, protected behavioral checks (build validation, jsdom search UI, Express routing) and recorded results for two OpenCode models in `RESULTS.md`.
- **Documentation**: README in English and Spanish (`README.md`, `README.es.md`), plus `docs/writing-tasks.md`, `docs/adapters.md` and `docs/security.md`.
- **Project files**: MIT `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, issue/PR templates, CI workflow (Node 22/24 on Ubuntu and Windows, plus a packed-tarball install smoke test) and a release-triggered npm publish workflow.
- **Docs detail**: documented the Windows `.cmd` shim limitation for prompts containing line breaks.
