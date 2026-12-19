import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "../src/config/load.js";
import { buildRunManifest } from "../src/core/manifest.js";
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
            "tasks/fix.patch": `diff --git a/src/value.js b/src/value.js
--- a/src/value.js
+++ b/src/value.js
@@ -1 +1 @@
-export const value = 1;
+export const value = 2;
`,
            "app/src/value.js": "export const value = 1;\n",
            "app/test/value.test.js": "// tests\n",
        });
        git(repo, ["init", "-q"]);
        git(repo, ["add", "-A"]);
        git(repo, ["commit", "-qm", "initial"]);
        const sha = git(repo, ["rev-parse", "HEAD"]);

        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const manifest = await buildRunManifest(project, project.tasks);

        expect(manifest.configHash).toMatch(/^[0-9a-f]{64}$/);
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
    }, 60_000);
});
