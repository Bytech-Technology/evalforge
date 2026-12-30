# Adapters: evaluating real agents

An adapter turns "the thing that might solve the task" into a uniform result:

```ts
interface AgentOutcome {
    status: "completed" | "error" | "timeout";
    durationMs: number;
    exitCode?: number | null;
    transcript: string;
    error?: string;
    tokens?: { inputTokens: number; outputTokens: number };
    /** USD cost for this trial, or omitted when unknown. `0` is a real zero, not unknown. */
    costUsd?: number;
    /** `estimated` when EvalForge derived it from usage and pricing; `reported` or omitted otherwise. */
    costSource?: "reported" | "estimated";
}
```

The adapter receives the prompt, the task metadata, the sandbox directory and a timeout. It may edit files in the sandbox; EvalForge grades whatever is there afterwards. This guide covers the four built-in adapters and how to get the most accurate numbers out of each.

## Choosing an adapter

| Adapter | Best for | Edits files | Reports tokens / cost |
| --- | --- | --- | --- |
| `command` | Full coding agents with a CLI in non-interactive mode (OpenCode, Claude Code, Codex, Aider, custom scripts) | Whatever the CLI does in the sandbox | No — columns show `—` |
| `openai` | Comparing models behind an OpenAI-compatible API; scripted, tool-using LLM loops | Via four built-in file tools | Yes, from `usage` + optional pricing |
| `oracle` | Benchmark sanity check: applies `goldenPatch` | Yes, via `git apply` | No |
| `noop` | Benchmark sanity check: does nothing | No | No |

A typical suite mixes `oracle`, `noop` and one or more real agents:

```yaml
agents:
  oracle: { adapter: oracle }
  noop: { adapter: noop }
  claude: { adapter: command, command: claude, args: ["-p", "{prompt}", "--permission-mode", "acceptEdits"] }
  gpt: { adapter: openai, model: gpt-4.1-mini }
```

Only the selected agents run (`-a`); `oracle` and `noop` cost nothing.

## `command`: wrapping a CLI agent

```yaml
agents:
  my-agent:
    adapter: command
    command: my-agent
    args: ["run", "--prompt", "{prompt}", "--yes"]
    timeoutSec: 240
```

Execution model:

- `command` is spawned directly (no shell) inside the sandbox directory, which is also the process's `cwd`. On Windows, `.cmd`/`.bat` shims such as `npx.cmd`, `opencode.cmd` or `claude.cmd` are resolved and escaped correctly.
- `args` are passed verbatim after replacing placeholders: `{prompt}`, `{workdir}`, `{taskId}`, `{trial}`. Replacement happens inside each argument, so `--dir={workdir}` works.
- Environment: the full parent environment plus `EVALFORGE_PROMPT`, `EVALFORGE_TASK_ID`, `EVALFORGE_WORKDIR`, `EVALFORGE_TRIAL`. Existing API keys (for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) are inherited; EvalForge does not read, log or store them.
- stdin is closed (ignored). Agents must run in non-interactive / auto-approve mode or they will wait and hit the timeout.
- stdout and stderr are captured (up to 512 KB each, further truncated to `defaults.maxOutputChars` in the transcript) and stored as the trial transcript, prefixed with the rendered command line. When output exceeds the cap, the transcript keeps the head (25%) and the tail (75%) separated by `...[truncated]...`, so messages near the end of a long run are not lost.
- Failed and timed-out outcomes keep the last 500 characters of stderr (or stdout when stderr is empty) in `agentOutcome.outputTail` (prefixed with `...` when cut), and append them to `error` after an `Output tail:` header. This is what lets a `quota` policy recognize a rate-limit message even after pages of logs (see below).
- On timeout, the whole process tree is killed (`taskkill /T /F` on Windows, process-group `SIGKILL` elsewhere), the status is `timeout`, and the error reads `Command timed out after 2m 0s.` style formatted duration.
- Exit code `0` → `completed`; anything else → `error` with `Command exited with code N (signal ...)`. A missing executable is reported as an error rather than throwing.

### Why direct spawn instead of a shell

Prompts are adversarial strings for shells: quotes, `&`, `|`, `>`, `%`, newlines. EvalForge never routes `args` through `cmd.exe` or `/bin/sh`; `cross-spawn` passes them as real argv and handles `.cmd` shims. This is covered by an adapter test with a prompt containing `Fix A & B <now> (careful!) "quoted"`. If you need shell features, put them in a wrapper script instead of hoping the prompt survives.

### Windows `.cmd` shims and line breaks

On Windows, `cross-spawn` resolves `.cmd`/`.bat` shims (for example `opencode.cmd`, installed by npm) through `cmd.exe`. `cmd.exe` cannot receive an argument that contains a line break, so a prompt with `\n` fails with:

```text
Arguments cannot contain line breaks when executed through cmd.exe
```

This is a platform limitation, not an EvalForge escaping bug. Options:

- Keep task prompts on one line. In YAML, use a folded scalar (`prompt: >-`) so the prompt is a single line; this is what the [real-world example](https://github.com/Bytech-Technology/evalforge/tree/main/examples/real-world) does.
- Point `command` at the underlying `.exe` directly (for example the OpenCode binary) when it accepts the same arguments.
- Use a wrapper script that reads `EVALFORGE_PROMPT` and passes it to the CLI in a way that supports newlines.

### Examples

Verify each tool's flags against your installed version; they change.

```yaml
agents:
  # OpenCode — run non-interactively in the current directory
  opencode:
    adapter: command
    command: opencode
    args: ["run", "{prompt}"]

  # Claude Code — print mode, auto-approve edits
  claude:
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

Some CLIs refuse to run in a directory they haven't "trusted", or insist on a git repository. EvalForge's sandbox is always a fresh git repository with a baseline commit, which satisfies most of those checks. If a CLI writes state to your home directory, that's shared across trials; prefer per-tool flags or environment variables that isolate config when you need clean runs.

### Wrapper scripts

When argument passing isn't enough — you need to post-process the transcript, collect the agent's own token report, or retry — write a small script. It runs inside the sandbox with the task prompt in `EVALFORGE_PROMPT`:

```yaml
agents:
  wrapped:
    adapter: command
    command: node
    args: ["../agent-wrapper.mjs"]   # careful: cwd is the sandbox, use an absolute path
```

Prefer an absolute path or a binary on `PATH`; the sandbox contains only the task repository. A wrapper can call the real CLI, parse its JSON output, append a summary to stdout (which becomes the transcript) and exit non-zero when the agent failed. Scripts invoked by the `command` adapter are trusted code on the host: they can do anything your user can.

### Rate limits and quota pauses

Free tiers and rate-limited APIs exit non-zero with a message such as `429 Too Many Requests` or `Free usage limit reached`. Without configuration that is just a failed trial. Add a `quota` block to the agent to turn those exits into a controlled pause instead:

```yaml
agents:
  opencode-free:
    adapter: command
    command: opencode
    args: ["run", "--auto", "--model", "opencode/deepseek-v4.1-flash-free", "{prompt}"]
    timeoutSec: 300
    quota:
      flags: "i"
      mode: wait
      cooldownSec: 120
      maxWaitSec: 3600
      probe:
        command: opencode
        args: ["run", "--auto", "--model", "opencode/deepseek-v4.1-flash-free", "Reply with exactly: OK"]
        timeoutSec: 150
```

The pattern is matched against `outputTail`, `error` and the transcript of **error** outcomes only. Matched attempts get `status: "deferred"` (not graded, not counted as failures); `stop` mode pauses the run with exit code `3`, while `wait` mode sleeps `cooldownSec`, runs the probe in the project root and retries the same trial until the probe exits `0` or `maxWaitSec` is exhausted. The deferred trial stays pending for `evalforge run --resume`. Deferred attempts are excluded from every metric and listed in the report. See the README's [Quota and rate-limit policy](https://github.com/Bytech-Technology/evalforge#quota-and-rate-limit-policy-all-adapters) section for the full field reference and semantics.

The `quota` block is generic (it works for any adapter). Tool-specific orchestration — inspecting an agent's own database or log files for rate-limit events, locating the binary, building a wrapper that isolates per-trial state — belongs in the wrapper script, not in EvalForge. A complete OpenCode free-tier example lives in the [evalforge-benchmarks](https://github.com/Bytech-Technology/evalforge-benchmarks) repository.

## `openai`: OpenAI-compatible models

```yaml
agents:
  gpt:
    adapter: openai
    baseUrl: https://api.openai.com/v1        # default
    apiKeyEnv: OPENAI_API_KEY                  # default
    model: gpt-4.1-mini
    maxSteps: 24
    maxOutputTokens: 4096
    temperature: 0.2
    headers:
      X-Title: EvalForge
    pricing:
      inputPerMillion: 0.4
      outputPerMillion: 1.6
    timeoutSec: 180
```

Every option except `model` has a default or is optional. `baseUrl` must point at the API root (EvalForge appends `/chat/completions`; trailing slashes are removed).

### Endpoint compatibility

The adapter sends a standard Chat Completions request:

```json
{
  "model": "gpt-4.1-mini",
  "messages": [ { "role": "system", "content": "..." }, { "role": "user", "content": "<task prompt>" } ],
  "tools": [ ... ],
  "tool_choice": "auto",
  "temperature": 0.2,
  "max_tokens": 4096
}
```

`temperature` and `max_tokens` are only sent when configured. The response must be OpenAI-shaped: `choices[0].message` with optional `content` and `tool_calls`, and optional `usage.prompt_tokens` / `usage.completion_tokens`. Providers and gateways that implement this format work out of the box:

| Provider | `baseUrl` | Key env | Notes |
| --- | --- | --- | --- |
| OpenAI | default | `OPENAI_API_KEY` | |
| OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | Set `headers.HTTP-Referer` and `headers.X-Title` if you want app attribution. |
| Groq | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | |
| Together | `https://api.together.xyz/v1` | `TOGETHER_API_KEY` | |
| Ollama (local) | `http://localhost:11434/v1` | — | Leave the env var unset; no `Authorization` header is sent. |
| vLLM / LM Studio / llama.cpp server | `http://localhost:<port>/v1` | — | Model must support tool calling, or the agent can't edit files. |

If the environment variable named by `apiKeyEnv` is unset or empty, the request is sent **without** an `Authorization` header. `evalforge validate` warns about this so you notice a missing key before running.

### The agent loop

The system prompt sets the contract:

> You are a coding agent being evaluated on a repository task. Work only inside the repository using the provided tools. Inspect the relevant files before editing them. Use write_file with the complete new file content (not a diff) and relative paths. Keep changes minimal and focused on the task. Do not touch .git or node_modules. When the task is complete, reply with a short summary of the changes and no tool calls.

The four tools are deliberately simple and deterministic:

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_files` | `path?` (default `.`) | Sorted relative file paths; skips `.git`, `node_modules`, `.evalforge`, `dist`, `coverage`; capped at 500 entries. |
| `read_file` | `path`, `startLine?`, `endLine?` | File content, or numbered lines for a range. Files over 60,000 characters are truncated with a marker. |
| `write_file` | `path`, `content` | Creates parent directories, writes UTF-8 content, returns `Wrote N chars to path.`. |
| `delete_file` | `path` | Deletes a file. |

Loop per request (up to `maxSteps`, default 24):

1. Check the deadline (`timeoutSec` for the whole trial, not per request). If it has passed, finish with `timeout`.
2. `POST /chat/completions` with `AbortSignal.timeout(remaining)`.
3. Accumulate `usage.prompt_tokens` and `usage.completion_tokens` from every response, including steps that only call tools.
4. If the assistant message has no `tool_calls`, the run finishes as `completed`, recording `[final] <content>` in the transcript.
5. Otherwise append the assistant message and execute every tool call in order. Unknown tools, invalid JSON arguments and rejected paths produce an error tool result that the model can read and recover from.
6. If the loop ends without a final answer, the outcome is `error`: `Agent exceeded maxSteps (N) without a final answer.` — token usage so far is still reported.

Other error outcomes: non-2xx HTTP responses become `API error <status>: <provider message>` (provider JSON `error.message` when present, otherwise raw text truncated to 300 characters); invalid JSON becomes `API returned invalid JSON.`; a response without `choices[0].message` becomes `API response has no choices[0].message.`; network failures become `Request failed: <message>`. Timeouts finish as `timeout` with `Agent timed out after ...`, and the trial fails either way.

### Tool sandboxing

The file tools are confined to the trial workspace:

- Paths must be non-empty relative strings. Absolute paths and `..` escapes throw.
- For writes and deletes, the resolved parent directory (after symlinks) must still be inside the workspace; dangling or escaping directory symlinks are refused before creating anything.
- `write_file` rejects symbolic links as write targets (dangling, internal or external) with `lstat` and uses `O_NOFOLLOW` where the platform supports it. A local TOCTOU race remains, especially on Windows; these tools constrain a confused model, not a hostile local process.
- Writing or deleting anything under a `.git`, `node_modules` or `.evalforge` path segment is refused.
- Reads follow the same path resolution, so `../secret` is rejected with `Path escapes the sandbox` and symlinks pointing outside the workspace are refused.

These checks protect the host from a confused model, not from a malicious local process. See [the security guide](security.md) for the full threat model.

### Tokens, cost and transcripts

- `tokens.inputTokens` / `tokens.outputTokens` are sums of `usage.prompt_tokens` / `usage.completion_tokens` over all requests in the trial. If the provider omits `usage`, the counters stay at zero.
- When `pricing` is set, `costUsd = inputTokens / 1e6 * inputPerMillion + outputTokens / 1e6 * outputPerMillion` and `costSource` is `estimated` (counted in `estimatedCost`). Pricing is per million tokens in USD and entirely under your control — check your provider's current prices. Without `pricing`, cost stays unknown (`null` totals, `— (0/N)` in cost columns) instead of `$0`; adapters that emit a numeric `costUsd` themselves are counted as `reportedCost` (including a real zero).
- The transcript is compact and auditable: one `[step N] ...` line per assistant message and tool call (`tool write_file src/text.js (1234 chars) -> ok`), plus `[final] ...`. It is not the raw API traffic; the HTML report and `run.json` store the full transcript and check output.

### Limitations of the `openai` adapter

This adapter is a **file-editing chat loop**, not a full coding agent. The model cannot execute tests or shell commands, so it works best on tasks where reading a few files and editing source is enough (small bug fixes, refactors with clear specs, single-file logic). On tasks that require running builds, exploring failures or installing dependencies, use a full CLI agent through the `command` adapter. The upside is comparability: every provider gets identical tools, an identical system prompt and deterministic sandboxing, which makes the numbers about the model rather than about a vendor's harness.

## Built-in reference agents

### `oracle`

```yaml
agents:
  oracle:
    adapter: oracle
```

Runs `git apply --whitespace=nowarn --ignore-whitespace <goldenPatchPath>` in the sandbox. Succeeds when the patch applies cleanly (checks still have to pass for the trial to pass). If the task has no `goldenPatch`, the outcome is `error` with `Task "<id>" has no goldenPatch; the oracle adapter needs one.` Apply timeouts are capped at 60 seconds.

### `noop`

```yaml
agents:
  noop:
    adapter: noop
```

Returns `completed` immediately with the transcript `noop: no changes applied`. Any check that fails on the untouched repo makes `noop` fail as expected.

## Writing a custom adapter

Config-driven adapters go through `createAdapter`, which understands the four built-in adapter types. Custom adapters are not loaded from config in v0.1. When you need one, you have two practical options:

1. **Wrap it as a command** (recommended for almost everyone). Write a small script or binary that performs the work and exits 0 on success; the `command` adapter handles the sandbox, timeout, process-tree kill and transcript.
2. **Drive the building blocks yourself** via the programmatic API: `createSandbox` (copy + baseline), `restoreBaselinePaths` (protect), `getDiffStats` (diff), and `summarizeResults` / `renderReport` for reporting. Your adapter implements the same contract as the built-in ones (accept a run context, return an `AgentOutcome`), so you can mix the results into a `RunResult` and render the same report.

If you extend EvalForge itself, the adapter contract lives in `src/adapters/types.ts`: accept the run context, edit files only inside `ctx.workdir`, and return an outcome. Conventions:

- Don't throw for expected failures; return `{ status: "error", error }` or `{ status: "timeout", error }`. (`runSuite` catches crashes and records `Adapter crashed: ...`, but a clean error is more useful.)
- Always return `durationMs` and a `transcript` string, even on failure.
- Report `tokens` / `costUsd` only when the provider actually reported them; `undefined` renders as `—`.
- Use `formatDuration(ctx.timeoutMs)` in timeout messages to match the built-in wording.
