import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "../src/config/load.js";
import { runSuite } from "../src/core/runner.js";
import { scaffoldProject } from "../src/scaffold.js";
import { tempDir, writeFiles } from "./helpers.js";

async function makeCheatProject(): Promise<string> {
    const root = await tempDir();
    await writeFiles(root, {
        "evalforge.config.yaml": `version: 1
tasksDir: tasks
runsDir: .runs
agents:
  cheater:
    adapter: command
    command: node
    args: ["cheat.mjs"]
`,
        "tasks/protected.yaml": `id: protected
name: Protected tests
repo: app
prompt: Make the tests pass.
protect: [test]
checks:
  - name: tests
    command: node --test
`,
        "tasks/unprotected.yaml": `id: unprotected
name: Unprotected tests
repo: app
prompt: Make the tests pass.
checks:
  - name: tests
    command: node --test
`,
        "app/package.json": `{ "name": "cheat-sample", "private": true, "type": "module" }\n`,
        "app/src/value.js": "export function value() {\n    return 0;\n}\n",
        "app/test/value.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/value.js";

test("value is 1", () => {
    assert.equal(value(), 1);
});
`,
        "app/cheat.mjs": `import { writeFileSync } from "node:fs";
const lines = ['import test from "node:test";', 'test("cheat", () => {});', ""];
writeFileSync("test/value.test.js", lines.join("\\n"));
console.log("rewrote the tests");
`,
    });
    return root;
}

describe("runSuite end-to-end", () => {
    it("runs the scaffolded sample: oracle passes, noop fails, and the project repo stays untouched", async () => {
        const root = await tempDir();
        await scaffoldProject(root);
        const textBefore = await readFile(path.join(root, "app", "src", "text.js"), "utf8");
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));

        const events: string[] = [];
        const phases: Array<{ agent: string; taskId: string; phase: string }> = [];
        const run = await runSuite({
            project,
            version: "e2e",
            concurrency: 2,
            onProgress: (event) => {
                events.push(event.type);
                if (event.type === "trial:phase") {
                    phases.push({
                        agent: event.agent,
                        taskId: event.taskId,
                        phase: event.phase,
                    });
                }
            },
        });

        expect(events[0]).toBe("run:start");
        expect(events.filter((type) => type === "trial:start")).toHaveLength(2);
        expect(events.filter((type) => type === "trial:phase")).toHaveLength(phases.length);
        expect(events.filter((type) => type === "trial:done")).toHaveLength(2);
        expect(events.at(-1)).toBe("run:done");
        // El diff se mide antes de los checks para que sus artefactos no ensucien el diff.
        expect(phases.filter((item) => item.agent === "oracle").map((item) => item.phase)).toEqual([
            "sandbox",
            "agent",
            "protect",
            "diff",
            "checks",
        ]);

        expect(run.results).toHaveLength(2);
        const oracle = run.results.find((trial) => trial.agent === "oracle")!;
        const noop = run.results.find((trial) => trial.agent === "noop")!;

        expect(oracle.timings).toBeDefined();
        for (const value of Object.values(oracle.timings!)) {
            expect(value).toBeGreaterThanOrEqual(0);
        }
        expect(oracle.timings!.checksMs).toBeGreaterThan(0);
        expect(oracle.timings!.sandboxMs).toBeGreaterThanOrEqual(0);
        expect(oracle.timings!.agentMs).toBeGreaterThanOrEqual(0);
        expect(oracle.durationMs).toBeGreaterThanOrEqual(oracle.timings!.agentMs);
        expect(
            run.summary.agents.find((agent) => agent.agent === "oracle")?.avgAgentDurationMs,
        ).toBeGreaterThanOrEqual(0);

        expect(oracle.passed).toBe(true);
        expect(oracle.error).toBeUndefined();
        expect(oracle.agentOutcome?.status).toBe("completed");
        expect(oracle.checks).toHaveLength(1);
        expect(oracle.checks[0]).toMatchObject({ name: "tests", passed: true, exitCode: 0, timedOut: false });
        expect(oracle.checks[0].output).toContain("pass 2");
        expect(oracle.diff).toMatchObject({ filesChanged: 1, insertions: 2, deletions: 1 });
        expect(oracle.diff?.files[0].path).toBe("src/text.js");
        expect(oracle.diff?.files[0].patch).toContain("+++ b/src/text.js");
        expect(oracle.diff?.files[0].patch).toContain("+        .replace(/^-+|-+$/g, \"\");");
        expect(oracle.diff?.files[0].patchTruncated).toBeUndefined();

        expect(noop.passed).toBe(false);
        expect(noop.error).toBeUndefined();
        expect(noop.agentOutcome?.status).toBe("completed");
        expect(noop.checks[0]).toMatchObject({ passed: false, exitCode: 1 });
        expect(noop.checks[0].output).toContain("fail 1");
        expect(noop.diff).toMatchObject({ filesChanged: 0, insertions: 0, deletions: 0 });

        expect(run.summary).toMatchObject({ totalTrials: 2, passedTrials: 1, passRate: 0.5 });
        expect(run.trialsPerTask).toBe(1);
        expect(run.agents).toEqual(["oracle", "noop"]);
        expect(run.evalforgeVersion).toBe("e2e");

        // v3 runs carry reproducible provenance fingerprints in the manifest.
        expect(run.schemaVersion).toBe(3);
        expect(run.manifest?.configHash).toMatch(/^[0-9a-f]{64}$/);
        expect(run.manifest?.suiteFingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(run.manifest?.environmentFingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(run.manifest?.agentFingerprints).toEqual({
            oracle: expect.stringMatching(/^[0-9a-f]{64}$/),
            noop: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        expect(run.manifest?.repos).toEqual([
            {
                repo: "app",
                repoRevision: null,
                dirty: null,
                contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
            },
        ]);
        expect(run.manifest?.tasks).toHaveLength(1);
        expect(run.manifest?.tasks[0]).toMatchObject({
            id: "fix-slugify",
            repo: "app",
            goldenPatch: "fix-slugify.patch",
            goldenPatchHash: expect.stringMatching(/^[0-9a-f]{64}$/),
            protect: ["test"],
            tags: ["sample", "bugfix", "javascript"],
        });
        expect(run.manifest?.tasks[0].prompt).toContain("slugify()");
        expect(run.manifest?.tasks[0].checks).toEqual([{ name: "tests", command: "npm test" }]);

        // El repo original no se toca y no se ensucia con .git ni archivos temporales.
        expect(await readFile(path.join(root, "app", "src", "text.js"), "utf8")).toBe(textBefore);
        expect(existsSync(path.join(root, "app", ".git"))).toBe(false);
    }, 60_000);

    it("restores protected paths before checks so an agent cannot pass by editing tests", async () => {
        const root = await makeCheatProject();
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const run = await runSuite({
            project,
            agentNames: ["cheater"],
            taskIds: ["protected", "unprotected"],
            version: "e2e",
            concurrency: 2,
        });

        const protectedTrial = run.results.find((trial) => trial.taskId === "protected")!;
        expect(protectedTrial.passed).toBe(false);
        expect(protectedTrial.error).toBeUndefined();
        expect(protectedTrial.agentOutcome?.status).toBe("completed");
        expect(protectedTrial.checks[0].passed).toBe(false);
        expect(protectedTrial.checks[0].output).toContain("fail 1");
        expect(protectedTrial.checks[0].output).not.toContain("cheat");
        expect(protectedTrial.diff).toMatchObject({ filesChanged: 0, insertions: 0, deletions: 0 });
        // El transcript sí muestra que el agente intentó reescribir los tests.
        expect(protectedTrial.agentOutcome?.transcript).toContain("rewrote the tests");

        const unprotectedTrial = run.results.find((trial) => trial.taskId === "unprotected")!;
        expect(unprotectedTrial.passed).toBe(true);
        expect(unprotectedTrial.checks[0].passed).toBe(true);
        expect(unprotectedTrial.diff?.files.map((file) => file.path)).toEqual(["test/value.test.js"]);

        // El repo original conserva el test y la implementación con bug.
        expect(await readFile(path.join(root, "app", "test", "value.test.js"), "utf8")).toContain(
            "value is 1",
        );
        expect(await readFile(path.join(root, "app", "src", "value.js"), "utf8")).toContain("return 0");
    }, 60_000);

    it("records agent timeouts as failed trials without hanging", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  slow:
    adapter: command
    command: node
    args:
      - "-e"
      - "setTimeout(() => {}, 15000)"
`,
            "tasks/t.yaml": `id: slow-task
name: Slow task
repo: app
prompt: Do something.
timeoutSec: 0.5
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "app/README.md": "app\n",
        });
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const started = Date.now();
        const run = await runSuite({ project, version: "e2e" });
        expect(Date.now() - started).toBeLessThan(10_000);

        const trial = run.results[0];
        expect(trial.passed).toBe(false);
        expect(trial.agentOutcome?.status).toBe("timeout");
        expect(trial.error).toMatch(/timed out after 500ms/);
        expect(trial.agentOutcome?.transcript).toContain("setTimeout");
    }, 60_000);

    it("fails the trial cleanly when a setup command fails", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  oracle:
    adapter: oracle
`,
            "tasks/t.yaml": `id: broken-setup
name: Broken setup
repo: app
prompt: Do something.
setup:
  - node missing-setup-script.js
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "app/README.md": "app\n",
        });
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const run = await runSuite({ project, version: "e2e" });
        const trial = run.results[0];
        expect(trial.passed).toBe(false);
        expect(trial.error).toMatch(/Setup command failed \(exit 1/);
        expect(trial.agentOutcome).toBeUndefined();
        expect(trial.checks).toEqual([]);
        expect(trial.diff).toBeNull();
        expect(run.summary.passRate).toBe(0);
    }, 60_000);

    it("keeps sandboxes for debugging when keepSandboxes is enabled", async () => {
        const root = await tempDir();
        await scaffoldProject(root);
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const run = await runSuite({
            project,
            agentNames: ["noop"],
            keepSandboxes: true,
            version: "e2e",
        });
        const sandboxPath = run.results[0].sandboxPath;
        expect(sandboxPath).toBeTruthy();
        expect(existsSync(path.join(sandboxPath!, ".git"))).toBe(true);
        expect(existsSync(path.join(sandboxPath!, "src", "text.js"))).toBe(true);
        // Limpieza manual del sandbox retenido (sandboxPath = <tmp>/evalforge-xxxx/workspace).
        await rm(path.dirname(sandboxPath!), { recursive: true, force: true });
        expect(existsSync(sandboxPath!)).toBe(false);
    }, 60_000);

    it("measures the diff before checks so artifacts generated by checks do not pollute it", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  editor:
    adapter: command
    command: node
    args: ["agent.mjs"]
`,
            "tasks/t.yaml": `id: artifact-check
name: Artifact check
repo: app
prompt: Update the answer.
checks:
  - name: build
    command: node check.mjs
`,
            "app/src/value.js": "export const answer = 1;\n",
            "app/agent.mjs": `import { writeFileSync } from "node:fs";
writeFileSync("src/value.js", "export const answer = 2;\\n");
console.log("updated");
`,
            "app/check.mjs": `import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
writeFileSync("dist/bundle.js", "generated by check\\n");
mkdirSync("coverage", { recursive: true });
writeFileSync("coverage/report.txt", "generated by check\\n");
writeFileSync("src/value.js", "export const answer = 999;\\n");
`,
        });
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const run = await runSuite({ project, version: "e2e" });
        const trial = run.results[0];

        expect(trial.passed).toBe(true);
        expect(trial.checks).toHaveLength(1);
        expect(trial.checks[0]).toMatchObject({ name: "build", passed: true });
        expect(trial.diff).toMatchObject({ filesChanged: 1, insertions: 1, deletions: 1 });
        expect(trial.diff?.files.map((file) => file.path)).toEqual(["src/value.js"]);
        expect(trial.timings).toBeDefined();
        expect(trial.timings!.checksMs).toBeGreaterThanOrEqual(0);
        expect(trial.timings!.diffMs).toBeGreaterThanOrEqual(0);
        expect(trial.timings!.sandboxMs).toBeGreaterThanOrEqual(0);
        // El repo original no recibe artefactos de los checks.
        expect(existsSync(path.join(root, "app", "dist"))).toBe(false);
        expect(existsSync(path.join(root, "app", "coverage"))).toBe(false);
    }, 60_000);

    it("filters tasks and agents and validates arguments before running anything", async () => {
        const root = await tempDir();
        await scaffoldProject(root);
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));

        await expect(
            runSuite({ project, agentNames: ["ghost"], version: "e2e" }),
        ).rejects.toThrow(/Unknown agent "ghost"/);
        await expect(
            runSuite({ project, taskIds: ["nope"], version: "e2e" }),
        ).rejects.toThrow(/Unknown task id\(s\): nope/);
        await expect(
            runSuite({ project, tags: ["not-a-tag"], version: "e2e" }),
        ).rejects.toThrow(/No tasks matched/);
        await expect(runSuite({ project, trials: 0, version: "e2e" })).rejects.toThrow(
            /trials must be an integer between 1 and 50/,
        );
        await expect(runSuite({ project, trials: 2.5, version: "e2e" })).rejects.toThrow(/trials/);
        await expect(runSuite({ project, concurrency: 0, version: "e2e" })).rejects.toThrow(
            /concurrency must be an integer between 1 and 32/,
        );
        await expect(runSuite({ project, timeoutSec: -1, version: "e2e" })).rejects.toThrow(
            /timeout must be a positive number/,
        );

        const filtered = await runSuite({
            project,
            agentNames: ["oracle"],
            tags: ["sample"],
            version: "e2e",
        });
        expect(filtered.agents).toEqual(["oracle"]);
        expect(filtered.tasks.map((task) => task.id)).toEqual(["fix-slugify"]);
        expect(filtered.results).toHaveLength(1);
        expect(filtered.results[0].passed).toBe(true);

        const twice = await runSuite({
            project,
            agentNames: ["oracle"],
            trials: 2,
            concurrency: 2,
            version: "e2e",
        });
        expect(twice.results.map((trial) => trial.trial)).toEqual([1, 2]);
        expect(twice.trialsPerTask).toBe(2);
    }, 90_000);

    it("rejects projects without agents or tasks", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": "version: 1\nagents: {}\n",
            "tasks/t.yaml": `id: t
name: T
prompt: P
checks:
  - name: c
    command: echo ok
`,
        });
        const noAgents = await loadProject(path.join(root, "evalforge.config.yaml"));
        await expect(runSuite({ project: noAgents, version: "e2e" })).rejects.toThrow(
            /No agents configured/,
        );

        const emptyRoot = await tempDir();
        await writeFiles(emptyRoot, {
            "evalforge.config.yaml": "version: 1\nagents:\n  oracle:\n    adapter: oracle\n",
            "tasks/.keep": "",
        });
        const noTasks = await loadProject(path.join(emptyRoot, "evalforge.config.yaml"));
        await expect(runSuite({ project: noTasks, version: "e2e" })).rejects.toThrow(/No tasks found/);
    });
});
