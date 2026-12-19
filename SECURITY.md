# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.2.x | Yes |
| 0.1.x | Security fixes only |

Security fixes are released for the latest published version.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub Security Advisories:

<https://github.com/Bytech-Technology/evalforge/security/advisories/new>

Include, as far as you can:

- A description of the issue and its impact.
- The EvalForge version (`evalforge --version`), OS and Node.js version.
- A minimal config/task/adapter that reproduces it.
- Whether the issue is in the CLI, sandbox, `protect` handling, report rendering, run storage, or an adapter.

You can expect an acknowledgement within a few days and a coordinated disclosure once a fix is available.

## Scope

EvalForge is a **local benchmark harness, not a hardened sandbox**. Its isolation model is documented in [`docs/security.md`](docs/security.md); please read it before reporting a limitation that is already documented there.

In scope:

- Command injection or argument escaping bugs in the CLI, task fields or adapters.
- Path traversal or sandbox escape in run ids, report paths, `protect` pathspecs, file tools or saved runs.
- Bypasses of `protect` restoration that let an agent pass by editing checks or fixtures.
- Secret leakage into `run.json`, transcripts or the HTML report (for example API keys).
- XSS or data-island breakout in the HTML report.
- Crashes or denial of service caused by malformed config, tasks or run files.

Out of scope:

- The fact that agents, setup commands and checks run with your user's privileges, can read files outside the sandbox, and can make network requests. Run untrusted code in a container or VM.
- Symlinked `node_modules` being writable from inside the sandbox.
- Provider-side handling of prompts and file contents sent through an `openai` adapter.
- Vulnerabilities in third-party agents or CLIs that EvalForge merely wraps through the `command` adapter.

## Safe defaults

- Keep `.env` files out of benchmark repositories; EvalForge skips them, but agents and checks run with the inherited environment.
- Use `sandbox.linkNodeModules: false` for untrusted code.
- Treat saved runs and reports as potentially sensitive: they include transcripts, diffs and check output.
- Pin the agents and dependencies you evaluate, and review task prompts and check commands before running them.
