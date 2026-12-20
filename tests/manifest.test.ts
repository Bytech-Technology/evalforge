import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { symlink } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "../src/config/load.js";
import { applyReportedAgentMetadata, buildRunManifest } from "../src/core/manifest.js";
import { makeOutcome, makeTrial } from "./factories.js";
import { tempDir, writeFiles } from "./helpers.js";

function git(cwd: string, args: string[]): string {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
        },
    }).trim();
}

describe("buildRunManifest", () => {
    it("captures task definitions, repo revision and a redacted config snapshot", async () => {
        const root = await tempDir();
        const repo = path.join(root, "app");
        const patch = `diff --git a/src/value.js b/src/value.js
--- a/src/value.js
+++ b/src/value.js
@@ -1 +1 @@
-export const value = 1;
+export const value = 2;
`;
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
defaults:
  trials: 2
agents:
  oracle:
    adapter: oracle
  openai-compatible:
    adapter: openai
    baseUrl: https://api.example.com/v1
    apiKeyEnv: MY_KEY_ENV
    model: test-model
    headers:
      Authorization: "Bearer super-secret"
      X-Api-Key: "secret-2"
      X-Trace: "keep-me"
`,
            "tasks/fix.yaml": `id: fix
name: Fix value
description: Change the value to 2.
repo: app
prompt: |
  Change value to 2.
  Keep tests passing.
setup:
  - node -e "process.exit(0)"
goldenPatch: fix.patch
checks:
  - name: unit
    command: node -e "process.exit(0)"
    timeoutSec: 10
  - name: lint
    command: node -e "process.exit(0)"
protect:
  - test
tags: [unit, sample]
timeoutSec: 45
`,
            "tasks/fix.patch": patch,
            "app/src/value.js": "export const value = 1;\n",
            "app/test/value.test.js": "// tests\n",
            "app/package-lock.json": '{"lockfileVersion":3}\n',
        });
        git(repo, ["init", "-q"]);
        git(repo, ["add", "-A"]);
        git(repo, ["commit", "-qm", "initial"]);
        const sha = git(repo, ["rev-parse", "HEAD"]);

        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const manifest = await buildRunManifest(project, project.tasks);
        const patchHash = createHash("sha256").update(patch).digest("hex");

        expect(manifest.configHash).toMatch(/^[0-9a-f]{64}$/);
        expect(manifest.suiteFingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(manifest.environmentFingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(manifest.agentFingerprints).toEqual({
            "openai-compatible": expect.stringMatching(/^[0-9a-f]{64}$/),
            oracle: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        expect(manifest.repos).toEqual([
            {
                repo: "app",
                repoRevision: sha,
                dirty: false,
                contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
            },
        ]);
        expect(manifest.environment).toMatchObject({
            platform: process.platform,
            arch: process.arch,
            node: process.version,
            lockfiles: [
                {
                    path: "app/package-lock.json",
                    sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
                },
            ],
        });
        expect(manifest.environment?.evalforge).toMatch(/^\d+\.\d+\.\d+/);
        expect(manifest.environment?.git).toMatch(/^git version/);
        expect(manifest.agents?.["openai-compatible"]).toMatchObject({
            adapter: "openai",
            provider: "openai-compatible",
            model: "test-model",
            command: null,
            cliVersion: null,
        });
        expect(manifest.agents?.oracle).toMatchObject({
            adapter: "oracle",
            provider: "builtin",
            model: null,
            command: null,
        });
        expect(manifest.config.defaults?.trials).toBe(2);
        const headers = manifest.config.agents["openai-compatible"];
        expect(headers.adapter).toBe("openai");
        if (headers.adapter === "openai") {
            expect(headers.headers).toEqual({
                Authorization: "[redacted]",
                "X-Api-Key": "[redacted]",
                "X-Trace": "keep-me",
            });
            // La config viva del proyecto no se muta al redactar.
            expect(project.config.agents["openai-compatible"]).toMatchObject({
                adapter: "openai",
                headers: { Authorization: "Bearer super-secret" },
            });
        }

        expect(manifest.tasks).toHaveLength(1);
        expect(manifest.tasks[0]).toEqual({
            id: "fix",
            name: "Fix value",
            description: "Change the value to 2.",
            source: "tasks/fix.yaml",
            repo: "app",
            repoRevision: sha,
            goldenPatch: "fix.patch",
            goldenPatchHash: patchHash,
            prompt: "Change value to 2.\nKeep tests passing.\n",
            setup: ['node -e "process.exit(0)"'],
            checks: [
                { name: "unit", command: 'node -e "process.exit(0)"', timeoutSec: 10 },
                { name: "lint", command: 'node -e "process.exit(0)"' },
            ],
            protect: ["test"],
            tags: ["unit", "sample"],
            timeoutSec: 45,
        });

        // Determinista entre llamadas con el mismo estado.
        const again = await buildRunManifest(project, project.tasks);
        expect(again.configHash).toBe(manifest.configHash);
        expect(again.suiteFingerprint).toBe(manifest.suiteFingerprint);
        expect(again.environmentFingerprint).toBe(manifest.environmentFingerprint);
        expect(again.agentFingerprints).toEqual(manifest.agentFingerprints);

        // Cambiar sólo el modelo no cambia la suite ni el entorno; sí cambia el agente.
        const openaiAgent = project.config.agents["openai-compatible"];
        expect(openaiAgent.adapter).toBe("openai");
        if (openaiAgent.adapter === "openai") {
            const modelChangedProject: typeof project = {
                ...project,
                config: {
                    ...project.config,
                    agents: {
                        ...project.config.agents,
                        "openai-compatible": { ...openaiAgent, model: "other-model" },
                    },
                },
            };
            const modelChanged = await buildRunManifest(
                modelChangedProject,
                modelChangedProject.tasks,
            );
            expect(modelChanged.suiteFingerprint).toBe(manifest.suiteFingerprint);
            expect(modelChanged.environmentFingerprint).toBe(manifest.environmentFingerprint);
            expect(modelChanged.agentFingerprints?.["openai-compatible"]).not.toBe(
                manifest.agentFingerprints?.["openai-compatible"],
            );
            expect(modelChanged.agentFingerprints?.oracle).toBe(
                manifest.agentFingerprints?.oracle,
            );
        }

        // Elegir un subconjunto de agentes tampoco cambia la suite.
        const onlyOracle = await buildRunManifest(project, project.tasks, {
            agentNames: ["oracle"],
        });
        expect(onlyOracle.suiteFingerprint).toBe(manifest.suiteFingerprint);
        expect(onlyOracle.agentFingerprints).toEqual({ oracle: manifest.agentFingerprints?.oracle });

        // Un cambio en el working tree (tracked o untracked) cambia la huella de la suite.
        await writeFiles(repo, { "src/value.js": "export const value = 3;\n" });
        const dirty = await buildRunManifest(project, project.tasks);
        expect(dirty.suiteFingerprint).not.toBe(manifest.suiteFingerprint);
        expect(dirty.configHash).toBe(manifest.configHash);
        expect(dirty.repos?.[0].dirty).toBe(true);
        expect(dirty.repos?.[0].contentHash).not.toBe(manifest.repos?.[0].contentHash);

        await writeFiles(repo, { "src/untracked.js": "export const extra = true;\n" });
        const untracked = await buildRunManifest(project, project.tasks);
        expect(untracked.suiteFingerprint).not.toBe(dirty.suiteFingerprint);
        expect(untracked.repos?.[0].contentHash).not.toBe(dirty.repos?.[0].contentHash);

        // El contenido del golden patch entra en la suite, no en el entorno ni en los agentes.
        const changedPatch = patch.replace("value = 2", "value = 4");
        await writeFiles(root, { "tasks/fix.patch": changedPatch });
        const patchChanged = await buildRunManifest(project, project.tasks);
        expect(patchChanged.tasks[0].goldenPatchHash).toBe(
            createHash("sha256").update(changedPatch).digest("hex"),
        );
        expect(patchChanged.tasks[0].goldenPatchHash).not.toBe(patchHash);
        expect(patchChanged.suiteFingerprint).not.toBe(untracked.suiteFingerprint);
        expect(patchChanged.environmentFingerprint).toBe(manifest.environmentFingerprint);
        expect(patchChanged.agentFingerprints).toEqual(manifest.agentFingerprints);

        // Cambiar un lockfile cambia el entorno y el contenido de la suite, no el agente.
        await writeFiles(repo, { "package-lock.json": '{"lockfileVersion":3,"changed":true}\n' });
        const lockfileChanged = await buildRunManifest(project, project.tasks);
        expect(lockfileChanged.environmentFingerprint).not.toBe(manifest.environmentFingerprint);
        expect(lockfileChanged.suiteFingerprint).not.toBe(patchChanged.suiteFingerprint);
        expect(lockfileChanged.agentFingerprints).toEqual(manifest.agentFingerprints);

        // La versión de EvalForge entra en el entorno y en el agente, no en la suite.
        const versionBumped = await buildRunManifest(project, project.tasks, { version: "9.9.9" });
        expect(versionBumped.suiteFingerprint).toBe(lockfileChanged.suiteFingerprint);
        expect(versionBumped.environmentFingerprint).not.toBe(lockfileChanged.environmentFingerprint);
        expect(versionBumped.agentFingerprints?.["openai-compatible"]).not.toBe(
            lockfileChanged.agentFingerprints?.["openai-compatible"],
        );

        // El fingerprint reportado por el proveedor actualiza el agente, no la suite.
        const reported = applyReportedAgentMetadata(manifest, [
            makeTrial({
                agent: "openai-compatible",
                taskId: "fix",
                agentOutcome: makeOutcome({
                    model: "test-model-2026-01-01",
                    modelFingerprint: "fp_provider_123",
                }),
            }),
        ]);
        expect(reported.agents?.["openai-compatible"].reportedModels).toEqual([
            "test-model-2026-01-01",
        ]);
        expect(reported.agents?.["openai-compatible"].modelFingerprints).toEqual([
            "fp_provider_123",
        ]);
        expect(reported.agentFingerprints?.["openai-compatible"]).not.toBe(
            manifest.agentFingerprints?.["openai-compatible"],
        );
        expect(reported.agentFingerprints?.oracle).toBe(manifest.agentFingerprints?.oracle);
        expect(reported.suiteFingerprint).toBe(manifest.suiteFingerprint);
        expect(reported.environmentFingerprint).toBe(manifest.environmentFingerprint);
    }, 60_000);

    it("redacts secrets from headers, URLs and command arguments without mutating config", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  api:
    adapter: openai
    baseUrl: https://user:pass@api.example.com/v1?api_key=query-secret&mode=fast
    apiKeyEnv: MY_API_KEY
    model: test-model
    headers:
      Authorization: "Bearer header-secret"
  cli:
    adapter: command
    command: node
    args:
      - agent.mjs
      - --api-key
      - arg-secret
      - --token=equals-secret
      - --model
      - fast
      - --tokenizer
      - keep-tokenizer
`,
            "tasks/t.yaml": `id: t
name: Task t
repo: app
prompt: Work.
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "app/README.md": "app\n",
        });
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const manifest = await buildRunManifest(project, project.tasks);
        const serialized = JSON.stringify(manifest);
        for (const secret of [
            "user:pass",
            "query-secret",
            "header-secret",
            "arg-secret",
            "equals-secret",
        ]) {
            expect(serialized).not.toContain(secret);
        }
        const api = manifest.config.agents.api;
        expect(api.adapter).toBe("openai");
        if (api.adapter === "openai") {
            expect(api.baseUrl).toContain("redacted@api.example.com");
            expect(api.baseUrl).toContain("mode=fast");
            expect(api.headers).toEqual({
                Authorization: "[redacted]",
            });
        }
        const cli = manifest.config.agents.cli;
        expect(cli.adapter).toBe("command");
        if (cli.adapter === "command") {
            expect(cli.args).toEqual([
                "agent.mjs",
                "--api-key",
                "[redacted]",
                "--token=[redacted]",
                "--model",
                "fast",
                "--tokenizer",
                "keep-tokenizer",
            ]);
        }
        // La config viva conserva los valores originales.
        const liveCli = project.config.agents.cli;
        expect(liveCli.adapter).toBe("command");
        if (liveCli.adapter === "command") {
            expect(liveCli.args).toContain("arg-secret");
        }
    }, 60_000);

    it("ignores excluded untracked files in dirty state and content fingerprint", async () => {
        const root = await tempDir();
        const repo = path.join(root, "app");
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  noop:
    adapter: noop
`,
            "tasks/t.yaml": `id: t
name: Task t
repo: app
prompt: Work.
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "app/README.md": "app\n",
        });
        git(repo, ["init", "-q"]);
        git(repo, ["add", "-A"]);
        git(repo, ["commit", "-qm", "initial"]);
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const clean = await buildRunManifest(project, project.tasks);

        await writeFiles(repo, {
            ".env": "SECRET=1\n",
            ".evalforge/state.json": "{}\n",
            "node_modules/pkg/index.js": "module.exports = 1;\n",
        });
        const ignoredOnly = await buildRunManifest(project, project.tasks);
        expect(ignoredOnly.repos?.[0].dirty).toBe(false);
        expect(ignoredOnly.repos?.[0].contentHash).toBe(clean.repos?.[0].contentHash);
        expect(ignoredOnly.suiteFingerprint).toBe(clean.suiteFingerprint);

        // Un archivo untracked relevante (incluidas plantillas .env.example) sí cuenta.
        await writeFiles(repo, { ".env.example": "SECRET=\n" });
        const relevant = await buildRunManifest(project, project.tasks);
        expect(relevant.repos?.[0].dirty).toBe(true);
        expect(relevant.repos?.[0].contentHash).not.toBe(clean.repos?.[0].contentHash);
        expect(relevant.suiteFingerprint).not.toBe(clean.suiteFingerprint);
    }, 60_000);

    it("hashes symlink targets without following them outside the sandbox", async () => {
        const root = await tempDir();
        const repo = path.join(root, "app");
        const outside = path.join(root, "outside");
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  noop:
    adapter: noop
`,
            "tasks/t.yaml": `id: t
name: Task t
repo: app
prompt: Work.
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "app/README.md": "app\n",
            "outside/data.txt": "version one\n",
        });
        await symlink(outside, path.join(repo, "linked"), process.platform === "win32" ? "junction" : "dir");
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const first = await buildRunManifest(project, project.tasks);

        await writeFiles(outside, { "data.txt": "version two\n" });
        const outsideChanged = await buildRunManifest(project, project.tasks);
        expect(outsideChanged.repos?.[0].contentHash).toBe(first.repos?.[0].contentHash);
        expect(outsideChanged.suiteFingerprint).toBe(first.suiteFingerprint);
    }, 60_000);

    it("changes the hash when config or a task changes and tolerates non-git repos", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  noop:
    adapter: noop
`,
            "tasks/t.yaml": `id: t
name: Task t
repo: app
prompt: First prompt.
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "app/README.md": "app\n",
        });
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const manifest = await buildRunManifest(project, project.tasks);
        expect(manifest.tasks[0].repoRevision).toBeNull();
        expect(manifest.tasks[0].goldenPatch).toBeUndefined();
        expect(manifest.tasks[0].timeoutSec).toBeUndefined();

        const changedConfig: typeof project = {
            ...project,
            config: {
                ...project.config,
                defaults: { ...project.config.defaults, trials: 3 },
            },
        };
        const configChanged = await buildRunManifest(changedConfig, changedConfig.tasks);
        expect(configChanged.configHash).not.toBe(manifest.configHash);
        expect(configChanged.suiteFingerprint).not.toBe(manifest.suiteFingerprint);

        const changedTask: typeof project = {
            ...project,
            tasks: [
                {
                    ...project.tasks[0],
                    task: { ...project.tasks[0].task, prompt: "Second prompt." },
                },
            ],
        };
        const taskChanged = await buildRunManifest(changedTask, changedTask.tasks);
        expect(taskChanged.configHash).not.toBe(manifest.configHash);
        expect(taskChanged.suiteFingerprint).not.toBe(manifest.suiteFingerprint);
        expect(manifest.repos?.[0].dirty).toBeNull();
    }, 60_000);
});
