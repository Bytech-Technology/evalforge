# Changelog

All notable changes to EvalForge are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/).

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
- **Project files**: MIT `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, issue/PR templates, CI workflow (Node 20/22/24 on Ubuntu and Windows, plus a packed-tarball install smoke test) and a release-triggered npm publish workflow.
- **Docs detail**: documented the Windows `.cmd` shim limitation for prompts containing line breaks.
