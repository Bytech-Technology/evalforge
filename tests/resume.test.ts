import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadProject } from "../src/config/load.js";
import { runSuite, type RunnerEvent } from "../src/core/runner.js";
import {
    checkpointPath,
    deleteCheckpoint,
    listResumableRuns,
    loadCheckpoint,
    loadRun,
    saveRun,
} from "../src/core/storage.js";
import { tempDir, writeFiles } from "./helpers.js";

const ENV_KEYS = [
    "EVALFORGE_TEST_STATE",
    "EVALFORGE_TEST_PROBE_STATE",
    "EVALFORGE_TEST_PROBE_OK",
    "EVALFORGE_TEST_QUOTA_TASKS",
] as const;

afterEach(() => {
    for (const key of ENV_KEYS) {
        delete process.env[key];
    }
});

function taskYaml(id: string, prompt = `Do ${id}.`): string {
    return `id: ${id}
name: Task ${id}
repo: app
prompt: ${prompt}
checks:
  - name: ok
    command: node -e "process.exit(0)"
`;
}

const AGENT_SCRIPT = `import { existsSync, readFileSync, writeFileSync } from "node:fs";

function bump(file) {
    const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    return {
        state,
        save() {
            writeFileSync(file, JSON.stringify(state));
        },
    };
}

const stateFile = process.env.EVALFORGE_TEST_STATE;
const taskId = process.env.EVALFORGE_TASK_ID;
const trial = process.env.EVALFORGE_TRIAL;
const key = taskId + "|" + trial;

const quotaTasks = (process.env.EVALFORGE_TEST_QUOTA_TASKS || "").split(",").filter(Boolean);
const attempts = stateFile ? bump(stateFile) : null;
const previous = attempts ? attempts.state[key] ?? 0 : 0;
if (attempts) {
    attempts.state[key] = previous + 1;
    attempts.save();
}

if (quotaTasks.includes(taskId) && previous === 0) {
    console.error("Error: Free usage limit reached (429)");
    process.exit(1);
}

console.log("completed " + key + " attempt " + (previous + 1));
`;

const PROBE_SCRIPT = `import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (process.env.EVALFORGE_TEST_PROBE_OK === "1") {
    process.exit(0);
}
const file = process.env.EVALFORGE_TEST_PROBE_STATE;
const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { calls: 0 };
state.calls += 1;
writeFileSync(file, JSON.stringify(state));
// Recover on the third probe so the default test needs two failed probes + one success.
process.exit(state.calls >= 3 ? 0 : 1);
`;

interface QuotaProjectOptions {
    mode: "stop" | "wait";
    cooldownSec?: number;
    maxWaitSec?: number;
    probe?: boolean;
    /** Tasks whose first agent attempt is aborted by a quota message. */
    quotaTasks?: string;
    checkpointable?: boolean;
}

async function makeQuotaProject(options: QuotaProjectOptions): Promise<string> {
    const root = await tempDir();
    const quotaLines = [
        `    quota:`,
        `      pattern: "free usage limit|quota|429"`,
        `      mode: ${options.mode}`,
        ...(options.cooldownSec !== undefined ? [`      cooldownSec: ${options.cooldownSec}`] : []),
        ...(options.maxWaitSec !== undefined ? [`      maxWaitSec: ${options.maxWaitSec}`] : []),
        ...(options.probe
            ? [
                  `      probe:`,
                  `        command: node`,
                  `        args: ["probe.mjs"]`,
                  `        timeoutSec: 10`,
              ]
            : []),
    ];
    await writeFiles(root, {
        "evalforge.config.yaml": `version: 1
tasksDir: tasks
runsDir: .evalforge/runs
defaults:
  trials: 1
  concurrency: 1
agents:
  flaky:
    adapter: command
    command: node
    args: ["agent.mjs"]
${quotaLines.join("\n")}
`,
        "tasks/q1.yaml": taskYaml("q1"),
        "tasks/q2.yaml": taskYaml("q2"),
        "app/README.md": "app\n",
        "app/agent.mjs": AGENT_SCRIPT,
        "probe.mjs": PROBE_SCRIPT,
    });
    return root;
}

async function runQuotaProject(
    root: string,
    quotaTasks: string,
    extra: Record<string, string> = {},
    runOptions: { resumeRunId?: string; checkpoint?: boolean } = {},
) {
    process.env.EVALFORGE_TEST_STATE = path.join(root, "agent-state.json");
    process.env.EVALFORGE_TEST_PROBE_STATE = path.join(root, "probe-state.json");
    process.env.EVALFORGE_TEST_QUOTA_TASKS = quotaTasks;
    for (const [key, value] of Object.entries(extra)) {
        process.env[key] = value;
    }
    const project = await loadProject(path.join(root, "evalforge.config.yaml"));
    const events: RunnerEvent[] = [];
    const done: string[] = [];
    const started = Date.now();
    const run = await runSuite({
        project,
        version: "resume-test",
        checkpoint: runOptions.checkpoint ?? true,
        resumeRunId: runOptions.resumeRunId,
        onProgress: (event) => events.push(event),
        onTrialDone: (trial) => {
            done.push(`${trial.taskId}|${trial.trial}`);
        },
    });
    return { project, run, events, done, started };
}

async function makeLimitProject(): Promise<string> {
    const root = await tempDir();
    await writeFiles(root, {
        "evalforge.config.yaml": `version: 1
tasksDir: tasks
runsDir: .evalforge/runs
defaults:
  trials: 2
  concurrency: 1
agents:
  noop:
    adapter: noop
  ok:
    adapter: command
    command: node
    args: ["-e", "process.exit(0)"]
`,
        "tasks/t1.yaml": taskYaml("t1"),
        "tasks/t2.yaml": taskYaml("t2"),
        "tasks/t3.yaml": taskYaml("t3"),
        "app/README.md": "app\n",
    });
    return root;
}

describe("resumable runs, batches and quota policy", () => {
    it("runs a suite in batches with limitTasks, resumes the same run and keeps job order", async () => {
        const root = await makeLimitProject();
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));

        const firstEvents: RunnerEvent[] = [];
        const firstDone: string[] = [];
        const first = await runSuite({
            project,
            version: "resume-test",
            checkpoint: true,
            limitTasks: 2,
            onProgress: (event) => firstEvents.push(event),
            onTrialDone: (trial) => {
                firstDone.push(`${trial.taskId}/${trial.agent}/t${trial.trial}`);
            },
        });

        // 3 tasks x 2 agents x 2 trials = 12 planned; the first batch covers tasks t1 and t2.
        expect(first.pause).toMatchObject({
            reason: "limit",
            completedTrials: 8,
            totalTrials: 12,
            remainingTrials: 4,
            deferredTrials: 0,
        });
        expect(first.pause?.message).toContain(`--resume ${first.id}`);
        expect(first.results).toHaveLength(8);
        expect(first.results.map((trial) => trial.taskId)).toEqual([
            "t1", "t1", "t1", "t1", "t2", "t2", "t2", "t2",
        ]);
        expect(firstDone).toHaveLength(8);
        expect(firstEvents.at(-1)?.type).toBe("run:paused");
        expect(firstEvents.some((event) => event.type === "run:done")).toBe(false);
        expect(first.summary).toMatchObject({ totalTrials: 8, passedTrials: 8, passRate: 1 });

        // Partial runs never write run.json, are invisible to `runs` and appear as resumable.
        const runFolder = path.join(project.runsDir, first.id);
        expect(existsSync(path.join(runFolder, "run.json"))).toBe(false);
        const checkpointFile = checkpointPath(project.runsDir, first.id);
        expect(existsSync(checkpointFile)).toBe(true);
        const checkpoint = await loadCheckpoint(project.runsDir, first.id);
        expect(checkpoint.results).toHaveLength(8);
        expect(checkpoint.pause?.reason).toBe("limit");
        expect(checkpoint.plan).toMatchObject({
            agents: ["noop", "ok"],
            trialsPerTask: 2,
        });
        const resumable = await listResumableRuns(project.runsDir);
        expect(resumable.map((item) => item.id)).toEqual([first.id]);
        expect(resumable[0]).toMatchObject({
            totalTrials: 12,
            completedTrials: 8,
            pauseReason: "limit",
        });

        // Resuming with --limit 1 processes only the next open task (t3: 4 trials).
        const secondEvents: RunnerEvent[] = [];
        const secondDone: string[] = [];
        const second = await runSuite({
            project,
            version: "resume-test",
            checkpoint: true,
            resumeRunId: first.id,
            limitTasks: 1,
            onProgress: (event) => secondEvents.push(event),
            onTrialDone: (trial) => {
                secondDone.push(`${trial.taskId}/${trial.agent}/t${trial.trial}`);
            },
        });

        expect(second.id).toBe(first.id);
        expect(second.startedAt).toBe(first.startedAt);
        expect(second.pause).toBeUndefined();
        expect(second.resumedTimes).toBe(1);
        expect(second.durationMs).toBeGreaterThanOrEqual(first.durationMs);
        expect(secondDone).toHaveLength(4);
        expect(secondDone.every((item) => item.startsWith("t3/"))).toBe(true);
        expect(second.results).toHaveLength(12);
        // Final results follow task -> agent -> trial order, regardless of completion order.
        expect(second.results.map((trial) => `${trial.taskId}/${trial.agent}/t${trial.trial}`)).toEqual([
            "t1/noop/t1", "t1/noop/t2", "t1/ok/t1", "t1/ok/t2",
            "t2/noop/t1", "t2/noop/t2", "t2/ok/t1", "t2/ok/t2",
            "t3/noop/t1", "t3/noop/t2", "t3/ok/t1", "t3/ok/t2",
        ]);
        expect(second.summary).toMatchObject({ totalTrials: 12, passedTrials: 12, passRate: 1 });
        expect(secondEvents[0]).toMatchObject({
            type: "run:start",
            runId: first.id,
            totalTrials: 12,
            resumed: true,
            completedTrials: 8,
        });
        expect(secondEvents.filter((event) => event.type === "trial:start")).toHaveLength(4);
        expect(secondEvents.at(-1)?.type).toBe("run:done");
        // The checkpoint is removed once the run is complete.
        expect(existsSync(checkpointFile)).toBe(false);
        expect(await listResumableRuns(project.runsDir)).toEqual([]);
    }, 120_000);

    it("validates resume integrity: suite changes, unknown checkpoints, corrupt files and conflicts", async () => {
        const root = await makeLimitProject();
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const first = await runSuite({
            project,
            version: "resume-test",
            checkpoint: true,
            limitTasks: 1,
        });
        expect(first.pause?.reason).toBe("limit");

        await expect(
            runSuite({ project, version: "resume-test", resumeRunId: "missing-run" }),
        ).rejects.toThrow(/No resumable checkpoint found/);
        await expect(
            runSuite({
                project,
                version: "resume-test",
                resumeRunId: first.id,
                agentNames: ["noop"],
            }),
        ).rejects.toThrow(/Cannot combine resumeRunId with agentNames/);
        await expect(
            runSuite({ project, version: "resume-test", resumeRunId: first.id, trials: 1 }),
        ).rejects.toThrow(/Cannot combine resumeRunId with trials/);

        // Changing a task definition changes the suite fingerprint and blocks the resume.
        const taskFile = path.join(root, "tasks", "t2.yaml");
        const originalTask = await readFile(taskFile, "utf8");
        await writeFile(taskFile, taskYaml("t2", "A different prompt."), "utf8");
        const changedProject = await loadProject(path.join(root, "evalforge.config.yaml"));
        await expect(
            runSuite({ project: changedProject, version: "resume-test", resumeRunId: first.id }),
        ).rejects.toThrow(/benchmark suite changed/);
        await writeFile(taskFile, originalTask, "utf8");

        // A corrupt checkpoint fails loudly when resumed by id.
        const checkpointFile = checkpointPath(project.runsDir, first.id);
        const originalCheckpoint = await readFile(checkpointFile, "utf8");
        await writeFile(checkpointFile, "{broken", "utf8");
        await expect(
            runSuite({ project, version: "resume-test", resumeRunId: first.id }),
        ).rejects.toThrow(/corrupted/);
        await writeFile(checkpointFile, originalCheckpoint, "utf8");

        // A saved complete run with the same id cannot be resumed.
        await rm(checkpointFile, { force: true });
        await saveRun(project.runsDir, {
            ...first,
            pause: undefined,
            results: first.results,
            summary: first.summary,
        });
        const loaded = await loadRun(project.runsDir, first.id);
        expect(loaded.id).toBe(first.id);
        // Writing a checkpoint file next to run.json is detected as already complete.
        await writeFile(checkpointFile, originalCheckpoint, "utf8");
        await expect(
            runSuite({ project, version: "resume-test", resumeRunId: first.id }),
        ).rejects.toThrow(/already complete/);
        await deleteCheckpoint(project.runsDir, first.id);
    }, 120_000);

    it("defers quota-aborted trials in stop mode, excludes them from metrics and resumes cleanly", async () => {
        const root = await makeQuotaProject({ mode: "stop" });
        const first = await runQuotaProject(root, "q2");
        const { project, run: paused } = first;

        expect(paused.pause).toMatchObject({
            reason: "quota",
            agent: "flaky",
            mode: "stop",
            completedTrials: 1,
            totalTrials: 2,
            remainingTrials: 1,
            deferredTrials: 1,
        });
        expect(paused.pause?.message).toContain("Free usage limit");
        expect(paused.pause?.message).toContain(`--resume ${paused.id}`);
        // Only the completed trial is scored; the quota abort is deferred, never FAIL.
        expect(paused.results).toHaveLength(1);
        expect(paused.results[0]).toMatchObject({ taskId: "q1", status: "passed", passed: true });
        expect(paused.summary).toMatchObject({ totalTrials: 1, passedTrials: 1, passRate: 1 });
        expect(paused.deferredAttempts).toHaveLength(1);
        const deferred = paused.deferredAttempts![0];
        expect(deferred).toMatchObject({
            taskId: "q2",
            status: "deferred",
            passed: false,
            checks: [],
            diff: null,
        });
        expect(deferred.error).toMatch(/Quota\/rate limit/);
        expect(deferred.error).toContain("Free usage limit");
        expect(deferred.agentOutcome?.status).toBe("error");
        expect(deferred.agentOutcome?.outputTail).toContain("Free usage limit reached");
        expect(first.done).toEqual(["q1|1"]);
        expect(first.events.map((event) => event.type)).toContain("trial:deferred");
        expect(first.events.at(-1)?.type).toBe("run:paused");
        expect(first.events.some((event) => event.type === "trial:done" && event.trial.taskId === "q2")).toBe(false);

        // Checkpoint holds the completed trial, the deferred attempt and the pause metadata.
        const checkpoint = await loadCheckpoint(project.runsDir, paused.id);
        expect(checkpoint.results).toHaveLength(1);
        expect(checkpoint.deferred).toHaveLength(1);
        expect(checkpoint.pause?.reason).toBe("quota");
        expect(existsSync(path.join(project.runsDir, paused.id, "run.json"))).toBe(false);

        // Resuming retries q2 (now succeeding) and keeps the deferred attempt as history.
        const second = await runQuotaProject(root, "q2", {}, { resumeRunId: paused.id });
        expect(second.run.id).toBe(paused.id);
        expect(second.run.pause).toBeUndefined();
        expect(second.run.resumedTimes).toBe(1);
        expect(second.run.results.map((trial) => trial.taskId)).toEqual(["q1", "q2"]);
        expect(second.run.results.every((trial) => trial.passed)).toBe(true);
        expect(second.run.summary).toMatchObject({ totalTrials: 2, passedTrials: 2, passRate: 1 });
        expect(second.run.deferredAttempts).toHaveLength(1);
        expect(second.run.deferredAttempts![0].status).toBe("deferred");
        // q1 was not executed again; q2 ran twice in total (deferred + scored).
        const agentState = JSON.parse(
            await readFile(path.join(root, "agent-state.json"), "utf8"),
        ) as Record<string, number>;
        expect(agentState).toEqual({ "q1|1": 1, "q2|1": 2 });
        expect(second.events[0]).toMatchObject({
            type: "run:start",
            resumed: true,
            completedTrials: 1,
            totalTrials: 2,
        });
        expect(second.events.at(-1)?.type).toBe("run:done");
        expect(existsSync(checkpointPath(project.runsDir, paused.id))).toBe(false);
    }, 120_000);

    it("pauses on quota in stop mode even without a checkpoint, but writes nothing to disk", async () => {
        const root = await makeQuotaProject({ mode: "stop" });
        const result = await runQuotaProject(root, "q2", {}, { checkpoint: false });
        expect(result.run.pause?.reason).toBe("quota");
        expect(result.run.results).toHaveLength(1);
        expect(result.run.deferredAttempts).toHaveLength(1);
        expect(result.run.summary.totalTrials).toBe(1);
        expect(existsSync(result.project.runsDir)).toBe(false);
        expect(result.done).toEqual(["q1|1"]);
    }, 120_000);

    it("waits, probes and retries the same trial in wait mode until the agent recovers", async () => {
        const root = await makeQuotaProject({
            mode: "wait",
            cooldownSec: 0,
            maxWaitSec: 10,
            probe: true,
        });
        const result = await runQuotaProject(root, "q1");
        expect(result.run.pause).toBeUndefined();
        expect(result.run.results.map((trial) => trial.taskId)).toEqual(["q1", "q2"]);
        expect(result.run.results[0]).toMatchObject({ taskId: "q1", status: "passed", passed: true });
        expect(result.run.summary).toMatchObject({ totalTrials: 2, passedTrials: 2, passRate: 1 });
        expect(result.run.deferredAttempts).toHaveLength(1);
        expect(result.run.deferredAttempts![0].status).toBe("deferred");
        expect(result.run.resumedTimes).toBeUndefined();
        expect(result.done).toEqual(["q1|1", "q2|1"]);
        expect(result.events.filter((event) => event.type === "trial:deferred")).toHaveLength(1);
        // q1 starts twice (deferred + retried) and q2 once.
        expect(result.events.filter((event) => event.type === "trial:start")).toHaveLength(3);
        expect(result.events.filter((event) => event.type === "quota:wait")).toHaveLength(3);
        expect(result.events.filter((event) => event.type === "quota:retry")).toHaveLength(1);
        expect(result.events.at(-1)?.type).toBe("run:done");
        const probeState = JSON.parse(
            await readFile(path.join(root, "probe-state.json"), "utf8"),
        ) as { calls: number };
        expect(probeState.calls).toBe(3);
        const agentState = JSON.parse(
            await readFile(path.join(root, "agent-state.json"), "utf8"),
        ) as Record<string, number>;
        expect(agentState["q1|1"]).toBe(2);
        expect(existsSync(checkpointPath(result.project.runsDir, result.run.id))).toBe(false);
    }, 120_000);

    it("pauses when wait mode exhausts maxWaitSec and resumes once the probe recovers", async () => {
        const root = await makeQuotaProject({
            mode: "wait",
            cooldownSec: 0.01,
            maxWaitSec: 0.03,
            probe: true,
        });
        const first = await runQuotaProject(root, "q2");
        expect(first.run.pause).toMatchObject({
            reason: "quota",
            agent: "flaky",
            mode: "wait",
            waitBudgetExhausted: true,
            completedTrials: 1,
            totalTrials: 2,
            remainingTrials: 1,
            deferredTrials: 1,
        });
        expect(first.run.pause?.message).toContain("did not recover within 0.03s");
        expect(first.run.results.map((trial) => trial.taskId)).toEqual(["q1"]);
        expect(first.run.summary).toMatchObject({ totalTrials: 1, passedTrials: 1, passRate: 1 });
        expect(first.run.deferredAttempts).toHaveLength(1);
        expect(first.events.some((event) => event.type === "quota:wait")).toBe(true);
        expect(first.events.some((event) => event.type === "quota:retry")).toBe(false);
        expect(first.events.at(-1)?.type).toBe("run:paused");
        expect(existsSync(checkpointPath(first.project.runsDir, first.run.id))).toBe(true);
        const probeState = JSON.parse(
            await readFile(path.join(root, "probe-state.json"), "utf8"),
        ) as { calls: number };
        expect(probeState.calls).toBeGreaterThanOrEqual(1);

        // Once the probe reports recovery, resuming finishes without repeating q1.
        const second = await runQuotaProject(
            root,
            "q2",
            { EVALFORGE_TEST_PROBE_OK: "1" },
            { resumeRunId: first.run.id },
        );
        expect(second.run.pause).toBeUndefined();
        expect(second.run.resumedTimes).toBe(1);
        expect(second.run.results.map((trial) => trial.taskId)).toEqual(["q1", "q2"]);
        expect(second.run.results.every((trial) => trial.passed)).toBe(true);
        expect(second.run.summary).toMatchObject({ totalTrials: 2, passedTrials: 2, passRate: 1 });
        // The deferred attempt from the first invocation is preserved in history.
        expect(second.run.deferredAttempts).toHaveLength(1);
        expect(second.run.deferredAttempts![0].taskId).toBe("q2");
        expect(second.done).toEqual(["q2|1"]);
        expect(existsSync(checkpointPath(first.project.runsDir, first.run.id))).toBe(false);
    }, 120_000);
});
