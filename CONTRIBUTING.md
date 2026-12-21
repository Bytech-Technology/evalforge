# Contributing to EvalForge

Thanks for helping make coding-agent evaluation more honest and reproducible. Contributions of code, docs, bug reports and real-world task packs are welcome.

## Development setup

Requirements: **Node.js 22.12+** (22 or 24 LTS) and **git** on `PATH`.

```bash
git clone https://github.com/Bytech-Technology/evalforge.git
cd evalforge
npm install
npm run lint
npm run build
npm run typecheck
npm test
```

Useful commands:

```bash
npm run dev -- --help      # run the CLI from TypeScript sources (tsx)
npm run lint               # oxlint over src/, tests/ and scripts/ (warnings fail)
npm run build              # compile src/ to dist/
npm run typecheck          # typecheck src/ and tests/
npm test                   # Vitest suite
npm run test:coverage      # Vitest suite with enforced coverage thresholds
npm run test:watch         # watch mode
npm run bench              # synthetic sandbox/restore/diff benchmark
npm pack --dry-run         # inspect what would be published
```

The test suite uses local mock servers and temporary directories; it needs no API keys. Some tests create git repositories and run Node scripts, so git must be available.

## Project layout

```text
src/
  cli.ts              Commander CLI (init, validate, run, runs, compare, report)
  scaffold.ts         Templates for `evalforge init`
  config/             Zod schemas and project/task loading
  adapters/           oracle, noop, command, OpenAI-compatible, file tools
  core/               sandbox, runner pool, checks, verify, compare, manifest, stats, storage, types
  report/             HTML report, comparison/console rendering, live progress
  utils/              process execution, formatting, logging, errors
tests/                Vitest unit, adapter, sandbox, e2e and CLI tests
docs/                 guides
examples/real-world/  three-task benchmark over two public repositories
```

## Making changes

- **Match the surrounding style.** ESM, strict TypeScript, 4-space indentation in `src/` and `tests/`, small focused modules, no new dependency unless it is clearly justified.
- **Add tests for behavior.** A bug fix should have a regression test; a new adapter or CLI option should cover its success and failure paths. The suite already covers path escapes, `protect`, report escaping, timeouts and the full CLI workflow — extend those patterns rather than adding one-off scripts.
- **Keep the security model honest.** If a change affects isolation, `protect`, report rendering, secrets or process execution, update [`docs/security.md`](docs/security.md) and the relevant README section.
- **Windows matters.** The project supports Windows and CI runs there. Avoid POSIX-only shell assumptions; use `cross-spawn`/`node:path` and test path handling with spaces and backslashes.
- **No secrets in the repo.** Do not commit `.env` files, API keys, tokens, private repositories or run output containing them.

## Contributing tasks or examples

A task pack is a great contribution. Keep it:

- **Real.** Start from a repository state that fails for a real reason, and write the prompt like an issue report without leaking the solution.
- **Decisive.** `oracle` must pass and `noop` must fail (`evalforge run -a oracle -a noop`). A check that passes on the untouched repository protects nothing.
- **Protected.** Put tests, fixtures and check scripts under `protect` so an agent cannot edit its own grade.
- **Reproducible.** Pin setup commands, avoid network where possible, and keep prompts on one line if the example targets Windows `.cmd` shims (see [`docs/adapters.md`](docs/adapters.md#windows-cmd-shims-and-line-breaks)).
- **Small.** Prefer a focused task with a few behavioral assertions over a giant task with a brittle snapshot.

When adding a public-repository example, document the source URL, the commit or snapshot, and every local modification. Do not publish private code or uncommitted work without permission.

## Pull requests

Before opening a PR:

```bash
npm run build
npm run typecheck
npm test
npm pack --dry-run
```

In the PR description, include:

- What changed and why.
- How it was tested (commands and results).
- Any user-visible or security implications.
- For task/example packs: the `oracle`/`noop` results and source provenance.

Use clear commit messages (`feat:`, `fix:`, `docs:`, `test:`, `chore:`). Keep unrelated changes in separate PRs.

## Releasing (maintainers)

1. Update `version` in `package.json` and add a `CHANGELOG.md` entry.
2. Run `npm ci` and `npm run smoke:pack` to pack the tarball and exercise it in a clean consumer project.
3. Publish with `npm publish --access public` (requires `npm login`), or publish a GitHub release and let the `Publish` workflow use the `NPM_TOKEN` secret. `npm publish` runs the `prepublishOnly` gate automatically (lint, typecheck, coverage thresholds, build and `smoke:pack`), so a failing check aborts the publish.
4. Verify with `npm view evalforge-cli` and a clean `npm install -g evalforge-cli`.

Never commit an npm token or publish from a machine whose working tree contains secrets.

## Code of conduct

Be respectful and constructive. Harassment, personal attacks and publishing other people's private code or credentials are not acceptable. Report concerns privately through the repository's security advisory channel.
