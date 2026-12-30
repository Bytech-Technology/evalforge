import path from "node:path";
import { describe, expect, it } from "vitest";
import { findConfigFile, loadProject } from "../src/config/load.js";
import {
    commandAgentSchema,
    isSafeRelativePathspec,
    openaiAgentSchema,
    taskSchema,
} from "../src/config/schema.js";
import { tempDir, writeFiles } from "./helpers.js";

const BASE_CONFIG = `version: 1
tasksDir: tasks
runsDir: .data/runs
defaults:
  trials: 2
agents:
  oracle:
    adapter: oracle
  cli:
    adapter: command
    command: node
    args: ["-v"]
  api:
    adapter: openai
    model: test/model
`;

const TASK_A = `id: task-a
name: Task A
repo: repo
prompt: Do A
checks:
  - name: tests
    command: echo ok
tags: [fast, bugfix]
goldenPatch: patches/a.patch
protect: [test]
`;

const TASK_B = JSON.stringify({
    id: "task-b",
    name: "Task B",
    prompt: "Do B",
    checks: [{ name: "lint", command: "echo lint", timeoutSec: 12 }],
    timeoutSec: 60,
});

async function makeProject(): Promise<string> {
    const root = await tempDir();
    await writeFiles(root, {
        "evalforge.config.yaml": BASE_CONFIG,
        "tasks/a.yaml": TASK_A,
        "tasks/b.json": TASK_B,
        "repo/README.md": "repo\n",
        "tasks/patches/a.patch": "",
    });
    return root;
}

describe("loadProject", () => {
    it("loads config, agents and tasks with defaults applied", async () => {
        const root = await makeProject();
        expect(findConfigFile(root)).toBe(path.join(root, "evalforge.config.yaml"));

        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        expect(project.projectRoot).toBe(root);
        expect(project.tasksDir).toBe(path.join(root, "tasks"));
        expect(project.runsDir).toBe(path.join(root, ".data", "runs"));
        expect(project.config.defaults?.trials).toBe(2);
        expect(project.tasks.map((loaded) => loaded.task.id)).toEqual(["task-a", "task-b"]);

        const [a, b] = project.tasks;
        expect(a.task).toMatchObject({
            id: "task-a",
            name: "Task A",
            description: "",
            repo: "repo",
            setup: [],
            tags: ["fast", "bugfix"],
            protect: ["test"],
        });
        expect(a.repoDir).toBe(path.join(root, "repo"));
        expect(a.goldenPatchPath).toBe(path.join(root, "tasks", "patches", "a.patch"));
        expect(b.task).toMatchObject({
            description: "",
            repo: ".",
            setup: [],
            tags: [],
            protect: [],
            timeoutSec: 60,
        });
        expect(b.goldenPatchPath).toBeNull();

        expect(project.config.agents.cli).toEqual({
            adapter: "command",
            command: "node",
            args: ["-v"],
        });
        expect(project.config.agents.api).toMatchObject({
            adapter: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiKeyEnv: "OPENAI_API_KEY",
            maxSteps: 24,
        });
    });

    it("resolves config files in priority order", async () => {
        const root = await tempDir();
        expect(findConfigFile(root)).toBeNull();
        await writeFiles(root, { "evalforge.config.json": "{}" });
        expect(findConfigFile(root)).toMatch(/evalforge\.config\.json$/);
        await writeFiles(root, { "evalforge.config.yml": "version: 1" });
        expect(findConfigFile(root)).toMatch(/evalforge\.config\.yml$/);
        await writeFiles(root, { "evalforge.config.yaml": "version: 1" });
        expect(findConfigFile(root)).toMatch(/evalforge\.config\.yaml$/);
    });

    it("rejects duplicate task ids across files", async () => {
        const root = await makeProject();
        await writeFiles(root, { "tasks/duplicate.yaml": TASK_A });
        await expect(loadProject(path.join(root, "evalforge.config.yaml"))).rejects.toThrow(
            /Duplicate task id "task-a"/,
        );
    });

    it("reports the file and field for invalid tasks", async () => {
        const root = await makeProject();
        await writeFiles(root, {
            "tasks/broken.yaml": "id: broken\nname: Broken\nchecks: []\n",
        });
        await expect(loadProject(path.join(root, "evalforge.config.yaml"))).rejects.toThrow(
            /Invalid task broken\.yaml: (prompt|checks)/,
        );
    });

    it("rejects invalid agent definitions and unknown adapters", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1\nagents:\n  bad:\n    adapter: telepathy\n`,
        });
        await expect(loadProject(path.join(root, "evalforge.config.yaml"))).rejects.toThrow(/Invalid config/);
    });

    it("fails clearly when the tasks directory or config is missing", async () => {
        const root = await tempDir();
        await writeFiles(root, { "evalforge.config.yaml": "version: 1\nagents:\n  oracle:\n    adapter: oracle\n" });
        await expect(loadProject(path.join(root, "evalforge.config.yaml"))).rejects.toThrow(
            /Tasks directory not found/,
        );
        await expect(loadProject(path.join(root, "nope.yaml"))).rejects.toThrow(/Could not read config/);
    });
});

describe("schema helpers", () => {
    it("validates safe relative pathspecs for protect", () => {
        for (const ok of ["test", "test/unit", "src/**/*.test.ts", "packages/app/tests", "*.test.js"]) {
            expect(isSafeRelativePathspec(ok)).toBe(true);
        }
        for (const bad of [
            "",
            " ",
            "../outside",
            "a/../../b",
            "/etc/passwd",
            ".git/config",
            "a/.git/hooks",
            "C:\\Windows",
            ".",
            "./test",
            "*",
            "**",
            ":(exclude)test",
            ":!src",
        ]) {
            expect(isSafeRelativePathspec(bad)).toBe(false);
        }
        const base = {
            id: "t",
            name: "T",
            prompt: "P",
            checks: [{ name: "c", command: "echo ok" }],
        };
        expect(taskSchema.safeParse({ ...base, protect: ["../x"] }).success).toBe(false);
        expect(taskSchema.safeParse({ ...base, protect: ["test"] }).data?.protect).toEqual(["test"]);
        expect(taskSchema.safeParse({ ...base, id: "Bad Id" }).success).toBe(false);
        expect(taskSchema.safeParse({ ...base, checks: [] }).success).toBe(false);
    });

    it("parses quota policies on any agent and rejects invalid ones", () => {
        const parsed = commandAgentSchema.parse({
            adapter: "command",
            command: "x",
            quota: { mode: "wait", cooldownSec: 5, probe: { command: "node" } },
        });
        expect(parsed.quota).toEqual({
            pattern: expect.any(String),
            flags: "i",
            mode: "wait",
            cooldownSec: 5,
            probe: { command: "node", args: [], timeoutSec: 60 },
        });
        expect(
            commandAgentSchema.safeParse({
                adapter: "command",
                command: "x",
                quota: { pattern: "[" },
            }).success,
        ).toBe(false);
        // Builtin and OpenAI agents accept the shared quota field too.
        expect(
            openaiAgentSchema.safeParse({
                adapter: "openai",
                model: "m",
                quota: { pattern: "429", mode: "stop" },
            }).success,
        ).toBe(true);
    });

    it("applies defaults and bounds on agent schemas", () => {
        expect(commandAgentSchema.parse({ adapter: "command", command: "x" }).args).toEqual([]);
        expect(openaiAgentSchema.safeParse({ adapter: "openai" }).success).toBe(false);
        expect(
            openaiAgentSchema.safeParse({ adapter: "openai", model: "m", maxSteps: 0 }).success,
        ).toBe(false);
        expect(
            openaiAgentSchema.safeParse({
                adapter: "openai",
                model: "m",
                pricing: { inputPerMillion: -1, outputPerMillion: 0 },
            }).success,
        ).toBe(false);
    });
});
