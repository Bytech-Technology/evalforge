# Real-world example suite

Three benchmark tasks taken from two of the author's public repositories:

| Repository | Snapshot | Tasks |
| --- | --- | --- |
| [Bytech-Technology/ML_website](https://github.com/Bytech-Technology/ML_website) | `repos/ml-website` (static site, Node scripts) | `ml-build-guards` |
| [Bytech-Technology/toolBox](https://github.com/Bytech-Technology/toolBox) | `repos/toolbox` (Express + EJS app) | `toolsbox-accent-search`, `toolsbox-tool-routes` |

Both snapshots are built from the **committed public state** (HEAD) of each repository, not from local working copies. The only changes to each snapshot are:

- `tests/*.check.cjs` added: the benchmark's executable checks (protected from agent edits during grading).
- `repos/toolbox/package.json` + `package-lock.json`: `jsdom@31.3.0` added as a dev dependency so the search check can load the real EJS pages and scripts.
- `repos/toolbox/.env` omitted from the snapshot (EvalForge never copies `.env` files anyway).

`repos/ml-website` at `7eeb9c5` and `repos/toolbox` at `2c88428`.

## Tasks

| Task | Snapshot | What the agent must do | Check | Protected |
| --- | --- | --- | --- | --- |
| `ml-build-guards` | `repos/ml-website` | Validate `config.json` before building and fail on unresolved `__TOKEN__` placeholders with file + token details, without changing valid output. | `node tests/build.check.cjs` (9 assertions over real build runs) | `tests`, `goldenPatch` |
| `toolsbox-accent-search` | `repos/toolbox` | Make home and sidebar search case- and accent-insensitive, match category names, and make sidebar search work on the calculator page. | `node tests/search.check.cjs` (renders real EJS views, runs the page scripts in jsdom, drives the UI) | `tests`, `data/tools.json` |
| `toolsbox-tool-routes` | `repos/toolbox` | Fix the Express tool route so dedicated views (like `views/tools/calculator.ejs`) render instead of the generic placeholder. | `node tests/routes.check.cjs` (mounts the real Express router and makes HTTP requests) | `tests`, `goldenPatch` |

Each task has a `goldenPatch` so `oracle` can prove it is solvable and `noop` can prove the check fails on the untouched repository.

## Run it

From this directory:

```bash
# Build EvalForge first (from the repository root):
#   npm install && npm run build

# Sanity check: oracle must pass, noop must fail
node ../../dist/cli.js run -a oracle -a noop

# The real agents used for the published results
# (requires the OpenCode CLI and its free `opencode` provider models)
node ../../dist/cli.js run -a opencode-deepseek
node ../../dist/cli.js run -a opencode-big-pickle
```

Every run saves `run.json` and a self-contained `report.html` under `.evalforge/runs/`. See [RESULTS.md](RESULTS.md) for the recorded numbers, and [`docs/writing-tasks.md`](../../docs/writing-tasks.md) for how these tasks are authored.

> **Windows note:** `npm`-installed CLIs such as `opencode` run through a `.cmd` shim, and `cmd.exe` cannot receive arguments containing line breaks. Task prompts in this example are single-line YAML folded scalars (`>-`) for that reason. See the [adapter guide](../../docs/adapters.md#windows-cmd-shims-and-line-breaks) for details.

## Notes on the checks

- The checks are intentionally **behavioral**, not grep-based: `ml-build-guards` runs `scripts/build.js` on mutated temporary copies, `toolsbox-accent-search` operates the real UI (home cards, sidebar panel, close button) in jsdom, and `toolsbox-tool-routes` hits the real Express router over HTTP.
- `protect` restores `tests/` (and `data/tools.json` for the search task) from the baseline before checks and diff, so an agent cannot edit a check or the tool catalogue to pass.
- Setup installs dependencies inside each trial sandbox (`npm ci --ignore-scripts`). `sandbox.linkNodeModules: false` keeps the host's `node_modules` out of the picture.
