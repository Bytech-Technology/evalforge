import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    checkpointPath,
    deleteCheckpoint,
    getLatestResumableRun,
    getLatestRun,
    isSafeRunId,
    listResumableRuns,
    listRuns,
    loadCheckpoint,
    loadRun,
    runDir,
    saveRun,
    writeCheckpoint,
    writeFileAtomic,
} from "../src/core/storage.js";
import { configSchema } from "../src/config/schema.js";
import type { RunCheckpoint } from "../src/core/types.js";
import { makeOutcome, makeRun, makeTrial } from "./factories.js";
import { tempDir, writeFiles } from "./helpers.js";

function runWith(id: string, startedAt: string, passed: boolean, cost = 0) {
    return makeRun(
        [
            makeTrial({
                agent: "oracle",
                taskId: "task-a",
                passed,
                agentOutcome: {
                    status: "completed",
                    durationMs: 100,
                    exitCode: 0,
                    transcript: "",
                    costUsd: cost,
                },
            }),
        ],
        { id, startedAt, durationMs: 1000 },
    );
}

describe("run storage", () => {
    it("validates run ids so they cannot escape runsDir", () => {
        expect(isSafeRunId("20260101-000000-abcd")).toBe(true);
        expect(isSafeRunId("run_test.1")).toBe(true);
        for (const bad of ["", "../evil", "a/b", "a\\b", "..", ".hidden", "a b", "x".repeat(200)]) {
            expect(isSafeRunId(bad)).toBe(false);
            expect(() => runDir("C:/runs", bad)).toThrow(/Invalid run id/);
        }
    });

    it("saves a run atomically and loads it back", async () => {
        const runsDir = await tempDir();
        const run = runWith("20260101-000000-aaaa", "2026-01-01T10:00:00.000Z", true);
        const dir = await saveRun(runsDir, run);
        expect(dir).toBe(path.join(runsDir, run.id));
        expect(await readdir(dir)).toEqual(["run.json"]);

        const loaded = await loadRun(runsDir, run.id);
        expect(loaded).toEqual(run);
        expect(await readFile(path.join(dir, "run.json"), "utf8")).toBe(
            `${JSON.stringify(run, null, 2)}\n`,
        );
    });

    it("lists runs newest first, ignores corrupt folders and tolerates a missing runsDir", async () => {
        const runsDir = await tempDir();
        expect(await listRuns(runsDir)).toEqual([]);
        expect(await getLatestRun(runsDir)).toBeNull();

        await saveRun(runsDir, runWith("20260101-000000-aaaa", "2026-01-01T10:00:00.000Z", false));
        await saveRun(runsDir, runWith("20260102-000000-bbbb", "2026-01-02T10:00:00.000Z", true, 0.25));
        await saveRun(runsDir, runWith("20260103-000000-cccc", "2026-01-03T10:00:00.000Z", true));
        await writeFiles(runsDir, {
            "notes/readme.txt": "no es un run",
            "20260104-000000-dddd/run.json": "{broken json",
            "20260105-000000-eeee/run.json": JSON.stringify({ id: "x" }),
        });

        const runs = await listRuns(runsDir);
        expect(runs.map((item) => item.id)).toEqual([
            "20260103-000000-cccc",
            "20260102-000000-bbbb",
            "20260101-000000-aaaa",
        ]);
        expect(runs[0]).toMatchObject({
            passedTrials: 1,
            totalTrials: 1,
            passRate: 1,
            agents: ["oracle"],
            suiteFingerprint: null,
            environmentFingerprint: null,
            agentFingerprints: null,
        });
        expect(runs[1].totalCostUsd).toBeCloseTo(0.25, 6);
        expect((await getLatestRun(runsDir))?.id).toBe("20260103-000000-cccc");
    });

    it("fails with clear errors for missing or unsafe run ids", async () => {
        const runsDir = await tempDir();
        await expect(loadRun(runsDir, "missing-run")).rejects.toThrow(/Run "missing-run" not found/);
        await expect(loadRun(runsDir, "../outside")).rejects.toThrow(/Invalid run id/);
    });

    it("writes, loads, lists and deletes resumable checkpoints without touching completed runs", async () => {
        const runsDir = await tempDir();
        const startedAt = "2026-01-01T10:00:00.000Z";
        const manifest = {
            configHash: "c".repeat(64),
            config: configSchema.parse({ agents: {} }),
            tasks: [],
            suiteFingerprint: "f".repeat(64),
        };
        const completed = makeTrial({
            agent: "oracle",
            taskId: "task-a",
            passed: true,
            agentOutcome: makeOutcome(),
        });
        const deferred = makeTrial({
            agent: "oracle",
            taskId: "task-b",
            passed: false,
            status: "deferred",
            error: "quota",
            agentOutcome: makeOutcome({ status: "error", error: "quota" }),
        });
        const checkpoint: RunCheckpoint = {
            version: 1,
            runId: "20260101-100000-aaaa",
            startedAt,
            evalforgeVersion: "0.4.0-test",
            plan: {
                agents: ["oracle", "noop"],
                tasks: [
                    { id: "task-a", name: "Task A", tags: [] },
                    { id: "task-b", name: "Task B", tags: ["slow"] },
                ],
                trialsPerTask: 2,
            },
            manifest,
            results: [completed],
            deferred: [deferred],
            resumedTimes: 0,
            activeDurationMs: 1234,
            updatedAt: "2026-01-01T10:05:00.000Z",
            pause: {
                reason: "quota",
                message: "Agent oracle hit a quota/rate limit.",
                agent: "oracle",
                mode: "stop",
                completedTrials: 1,
                totalTrials: 8,
                remainingTrials: 7,
                deferredTrials: 1,
            },
        };

        await writeCheckpoint(runsDir, checkpoint);
        expect(checkpointPath(runsDir, checkpoint.runId)).toBe(
            path.join(runsDir, checkpoint.runId, "checkpoint.json"),
        );
        await expect(loadCheckpoint(runsDir, checkpoint.runId)).resolves.toEqual(checkpoint);
        // Partial runs are not listed as saved runs, but they are listed as resumable.
        expect(await listRuns(runsDir)).toEqual([]);
        const resumable = await listResumableRuns(runsDir);
        expect(resumable).toEqual([
            {
                id: checkpoint.runId,
                startedAt,
                updatedAt: checkpoint.updatedAt,
                agents: ["oracle", "noop"],
                tasks: 2,
                trialsPerTask: 2,
                totalTrials: 8,
                completedTrials: 1,
                deferredTrials: 1,
                pauseReason: "quota",
                pausedAgent: "oracle",
            },
        ]);
        expect((await getLatestResumableRun(runsDir))?.id).toBe(checkpoint.runId);

        // A corrupt checkpoint is ignored by the listing but fails loudly when loaded by id.
        await writeFiles(runsDir, {
            "20260102-100000-bbbb/checkpoint.json": "{not json",
            "20260103-100000-cccc/checkpoint.json": JSON.stringify({ version: 1, runId: "other" }),
        });
        expect((await listResumableRuns(runsDir)).map((item) => item.id)).toEqual([
            checkpoint.runId,
        ]);
        await expect(loadCheckpoint(runsDir, "20260102-100000-bbbb")).rejects.toThrow(/corrupted/);
        await expect(loadCheckpoint(runsDir, "20260103-100000-cccc")).rejects.toThrow(/corrupted/);
        await expect(loadCheckpoint(runsDir, "missing-run")).rejects.toThrow(
            /No resumable checkpoint found/,
        );

        // Completed runs are not resumable and their checkpoints are reported as already complete.
        const run = runWith(checkpoint.runId, startedAt, true);
        await saveRun(runsDir, run);
        await writeCheckpoint(runsDir, checkpoint);
        await expect(loadCheckpoint(runsDir, checkpoint.runId)).rejects.toThrow(/already complete/);
        expect((await listResumableRuns(runsDir)).map((item) => item.id)).not.toContain(
            checkpoint.runId,
        );
        await saveRun(runsDir, run);
        await deleteCheckpoint(runsDir, checkpoint.runId);
        expect(await readdir(path.join(runsDir, checkpoint.runId))).toEqual(["run.json"]);
        // Deleting an absent checkpoint is a no-op.
        await expect(deleteCheckpoint(runsDir, "missing-run")).resolves.toBeUndefined();
    });

    it("writeFileAtomic creates parent directories and replaces existing files", async () => {
        const dir = await tempDir();
        const target = path.join(dir, "nested", "report.html");
        await writeFileAtomic(target, "first");
        await writeFileAtomic(target, "second");
        expect(await readFile(target, "utf8")).toBe("second");
        expect(await readdir(path.dirname(target))).toEqual(["report.html"]);
    });
});
