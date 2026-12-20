# Security and isolation model

EvalForge executes code you did not necessarily write: coding agents, their tool calls, arbitrary setup commands and task checks. This document describes exactly what the harness isolates, what it does not, and how to run it safely with untrusted inputs.

**Short version:** EvalForge protects your source repository, your VCS history and `.env*` secrets from being copied into the sandbox, and it prevents agents from gaming checks by editing protected paths. It is **not** a container, VM or OS-level sandbox. Anything it runs can act with your user account's permissions. For hostile agents or tasks, run EvalForge inside a container, VM or throwaway user account with minimal credentials and network access.

## Trust boundaries

| Component | Runs where | Trust level |
| --- | --- | --- |
| EvalForge CLI, config/task parsing, report generation | Your machine, your user | Trusted |
| Copied repository inside the sandbox | Temporary directory | Untrusted content |
| `command` agent, `setup` commands, `check` commands | Sandbox directory, **your OS user**, your full environment | Untrusted code execution |
| `openai` adapter's HTTP calls | Network to the configured `baseUrl` | External provider |
| `openai` adapter's file tools | Inside the sandbox only | Enforced by EvalForge |

## What the sandbox guarantees

### 1. Your repository is never modified or used as a working directory

Every trial copies `repo` to a new temporary directory (`os.tmpdir()/evalforge-*/workspace`). Agents, setup commands and checks receive that path as their working directory. The temporary directory is deleted after the trial unless `--keep-sandboxes` is set. The original repository is not written to.

### 2. Sensitive files and VCS metadata are excluded from the copy

The copy filter (`src/core/sandbox.ts`) skips any path segment matching:

- `.git` — real history, remotes, hooks, credentials and stashes are never copied. A fresh repository with a single baseline commit is initialized inside the sandbox (local user `EvalForge Sandbox`, signing disabled, `core.autocrlf=false`, `core.quotepath=false`). Git hooks from the original repository are not present.
- `.evalforge` — saved runs and reports (which contain transcripts) are not copied.
- `node_modules` — existing dependencies are not copied. If `sandbox.linkNodeModules` is true (default) and the repo has `node_modules`, it is **symlinked** into the sandbox instead (a junction on Windows).
- `.env` and every `.env.*` file, in every directory, except templates ending in `.example`, `.sample`, `.template` or `.dist` (case-insensitive).

Additionally, the project's `tasksDir`, `runsDir` and any `sandbox.exclude` entries that fall inside the repository are excluded. When `repo: .`, this prevents task definitions (including golden patches), saved runs and excluded fixture caches from being visible to the agent.

> The exclusion is by file *name*. Secrets in other shapes (`config/secrets.json`, `.npmrc` with tokens, `id_rsa`, cloud credentials files, CI variables) are **not** filtered. Keep them outside the task repository or strip them before evaluation.

### 3. The original repository's dependencies are shared read-mostly

When `linkNodeModules` is enabled, the sandbox's `node_modules` is a symlink to the repository's real `node_modules`. This avoids reinstalling dependencies for every trial, but it means a process inside the sandbox can write through the link and modify your installed packages. It also means a build step inside the sandbox that rewrites files in `node_modules/.cache` or `.vite` affects the host copy. Set `sandbox.linkNodeModules: false` when the code under evaluation is untrusted, and install dependencies in `setup` (inside the sandbox copy) or vendor them.

### 4. Protected paths are restored from the baseline before grading

`protect` exists so an agent cannot pass by weakening the grader. For each protected pathspec, after the agent finishes and before checks run (and before the diff is measured):

```
git reset -q <baselineSha> -- <path>      # index = baseline (committed additions become untracked)
git checkout -- <path>                    # worktree = index (restores edits/deletions)
git clean -fdxq -- <path>                 # removes files not in the baseline (tracked-ignored included)
```

The reference is the baseline commit SHA recorded at sandbox creation (or after `setup`), not `HEAD`. Committing tampering does not help. Staging, deleting, renaming or adding new files inside a protected path does not help. Pathspecs are validated before a run starts to exclude absolute paths, `..`, `.git` segments, leading `*`/`**` (whole-repo match) and git pathspec magic (`:...`). If restoration fails for a reason other than "path not matched", the trial fails with `Could not restore protected paths (...)` even if the checks would pass.

Limits: `protect` covers only the listed paths. Test helpers, snapshots, fixtures, check scripts and test configuration (for example `vitest.config.ts`, `jest.config.js`, `conftest.py`) influence grading too — protect them if they matter. Restoration happens after the agent exits; during its run the agent can read and temporarily modify anything in the sandbox.

### 5. Built-in API tools are confined to the workspace

The `openai` adapter's tools (`list_files`, `read_file`, `write_file`, `delete_file`) resolve every path against the trial workspace:

- Empty, missing or NUL-containing paths are rejected.
- Absolute paths are rejected (`resolveInside`).
- Relative paths that resolve outside the root are rejected (`..` escapes, prefix tricks).
- Every existing target — including a symlink file — is resolved with `realpath` and must stay inside the workspace, so `read_file` and `list_files` cannot follow a symlink outside. `delete_file` removes the link itself, never its target.
- `write_file` rejects symbolic links as write targets — dangling, internal or external — using `lstat` before opening, and opens with `O_NOFOLLOW` on POSIX. On Windows, Node.js does not expose `O_NOFOLLOW`; the `lstat` check is still applied and a local race remains (EvalForge is not an OS-level sandbox).
- For `write_file` and `delete_file`, the nearest existing ancestor is resolved before any directory is created; a dangling symlink or one pointing outside the workspace is refused without creating directories on the other side.
- Write and delete reject any path containing a `.git`, `node_modules` or `.evalforge` segment.
- Read results over 60,000 characters are truncated; `list_files` is capped at 500 entries and hides `.git`, `node_modules`, `.evalforge`, `dist`, `coverage`.

Tool failures are returned to the model as error strings (`Error: Path escapes the sandbox: ../secret`) and never crash the run. The adapter does not execute shell commands, so a model cannot escape by asking for one — it can only call these four tools.

### 6. Reports are inert documents

`report.html` is self-contained: inline CSS, an inline decorative SVG, a small inline enhancement script (theme toggle, trial filters, expand/collapse) and a JSON data island, with no external fonts, images, scripts or `fetch` calls. All dynamic values pass through an HTML escaper for `& < > " '`, including the search index stored in `data-text` attributes. The full run is embedded as `<script type="application/json" id="evalforge-run">` with `<` serialized as `\u003c` (so `</script>` cannot terminate the block) and U+2028/U+2029 escaped. The enhancement script contains no dynamic data and does not fetch anything; with JavaScript disabled the report is still fully readable. The data island is for tooling.

Diffs, check outputs and agent transcripts are untrusted text rendered in `<pre>` blocks after escaping. When viewing saved runs in the terminal, control characters from agent output could still affect your terminal; avoid running `--keep-sandboxes` or inspecting transcripts from hostile agents in a sensitive terminal.

### 7. Run storage and path traversal

- Run ids must match `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$` and may not contain `..`. `evalforge report <runId>` and all storage functions validate ids before joining paths, so a run id cannot read or write outside `runsDir`.
- `run.json` and `report.html` are written atomically (temp file + rename) so interrupted runs don't leave half-written files.
- `listRuns` ignores entries that are not valid runs.
- `writeFileAtomic` creates parent directories for custom report paths (for example `--report reports/latest.html`); like any CLI writing to a path you specify, it overwrites that file.

### 8. Secrets stay out of artifacts

- `apiKeyEnv` names an environment variable; the value is read at request time and sent only as `Authorization: Bearer <value>` to the configured `baseUrl`. It is never written to `run.json`, `report.html` or transcripts.
- Custom `headers` in an `openai` agent config are sent with requests; if you put a secret directly in `headers`, it lives in your config file.
- The provider response body is not stored; only the outcome, usage and a compact transcript are.
- `command` agents inherit your environment. Whatever a CLI prints may end up in the transcript and in saved runs, so treat `.evalforge/runs/` as sensitive data.

## What is not guaranteed

- **No OS-level isolation.** Setup commands, checks and CLI agents run as your user, with access to your home directory, SSH keys, cloud metadata endpoints, environment variables (including API keys) and network. A malicious `command` agent or a malicious `check` command can exfiltrate anything you can read. Only evaluate code you trust, or isolate the whole EvalForge process:
  - run inside a container or VM with no host mounts beyond the task files;
  - use a dedicated low-privilege user with no personal credentials;
  - strip the environment (`env -i`) and pass only what the agent needs;
  - restrict egress if the agent does not need the network.
- **Symlinked `node_modules` is mutable** — see section 3.
- **Task definitions are code.** `prompt`, `checks`, `setup` and `goldenPatch` come from task files. A task that requires `protect` entries you didn't review is a red flag; task authors you don't trust are as dangerous as agents you don't trust.
- **Prompts and repository contents go to the model provider.** The `openai` adapter sends the task prompt, the system prompt and every file or tool result the model requests to `baseUrl`. Review your provider's data handling before evaluating proprietary code.
- **`protect` is not a blindfold.** Protected files are visible to the agent in the sandbox. They are restored only before grading.
- **Resource limits are timeouts only.** There is no memory, CPU or disk quota per trial. A rogue process can exhaust host resources until killed. `concurrency` limits parallel trials, not what one trial can spawn.

## Recommended setup for untrusted evaluation

1. **Containerize EvalForge itself.** Mount the benchmark project read-only or as a copy, mount a writable scratch volume for the temp directory, run as a non-root user, and disable network if the agent is local.
2. **Run credentials least-privilege.** If an agent needs an API key, give it a scoped key with a hard spend limit. Never run untrusted tasks with personal cloud credentials in the environment.
3. **Disable the shared dependency link:**

   ```yaml
   sandbox:
     linkNodeModules: false
   ```

   Install dependencies inside the sandbox in `setup` instead (for example `npm ci --ignore-scripts`).

4. **Pin what you grade.** Put test directories, snapshots, fixtures and test runner configuration in `protect`.
5. **Keep runs local.** Saved runs contain transcripts and check output. Review them before publishing or uploading the JSON/HTML as an artifact.
6. **Verify the baseline.** Before trusting a benchmark, run `evalforge run -a oracle -a noop` and read the report. A task where `noop` passes is a task whose checks protect nothing.

## Reporting a security issue

If you find a way to bypass `protect`, escape the file tools, or inject content into generated reports, please report it privately to the maintainers before opening a public issue.
