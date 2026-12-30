import { describe, expect, it } from "vitest";
import { compareRuns } from "../src/core/compare.js";
import type { RunManifestTask, RunResult, TrialResult } from "../src/core/types.js";
import { formatComparison } from "../src/report/compare.js";
import { makeOutcome, makeRun, makeTrial } from "./factories.js";

const ANSI = /\u001b\[[0-9;]*m/g;

function stripAnsi(text: string): string {
    return text.replace(ANSI, "");
}

function timed(agentMs: number) {
    return {
        sandboxMs: 100,
        setupMs: 0,
        agentMs,
        protectMs: 0,
        diffMs: 50,
        checksMs: 200,
    };
}

function taskDef(id: string, overrides: Partial<RunManifestTask> = {}): RunManifestTask {
    return {
        id,
        name: `Task ${id}`,
        description: "",
        source: `tasks/${id}.yaml`,
        repo: "app",
        repoRevision: "0123456789abcdef",
        prompt: "Do the task.",
        setup: [],
        checks: [{ name: "tests", command: "npm test" }],
        protect: [],
        tags: [],
        ...overrides,
    };
}

function manifestWith(
    tasks: RunManifestTask[],
    suiteFingerprint?: string,
): RunResult["manifest"] {
    return {
        configHash: "config-hash",
        ...(suiteFingerprint !== undefined ? { suiteFingerprint } : {}),
        config: { version: 1, tasksDir: "tasks", runsDir: ".evalforge/runs", agents: {} },
        tasks,
    };
}

function suiteRun(
    results: TrialResult[],
    options: {
        id: string;
        suiteFingerprint?: string;
        tasks?: RunManifestTask[];
        durationMs?: number;
        evalforgeVersion?: string;
        includeManifest?: boolean;
        agents?: string[];
        deferredAttempts?: TrialResult[];
    },
): RunResult {
    const tasks =
        options.tasks ??
        [...new Set(results.map((trial) => trial.taskId))]
            .sort()
            .map((id) => taskDef(id));
    return makeRun(results, {
        id: options.id,
        schemaVersion: options.includeManifest === false ? 1 : 3,
        durationMs: options.durationMs,
        evalforgeVersion: options.evalforgeVersion ?? "0.3.0",
        ...(options.agents ? { agents: options.agents } : {}),
        ...(options.deferredAttempts ? { deferredAttempts: options.deferredAttempts } : {}),
        ...(options.includeManifest === false
            ? {}
            : { manifest: manifestWith(tasks, options.suiteFingerprint) }),
    });
}

describe("compareRuns", () => {
    const suiteTasks = [taskDef("task-1"), taskDef("task-2")];
    const base = suiteRun(
        [
            makeTrial({
                agent: "agent-a",
                taskId: "task-1",
                passed: true,
                timings: timed(1000),
                agentOutcome: makeOutcome({ costUsd: 0.02, costSource: "reported" }),
            }),
            makeTrial({
                agent: "agent-a",
                taskId: "task-2",
                passed: false,
                timings: timed(2000),
                agentOutcome: makeOutcome({ costUsd: 0.01, costSource: "estimated" }),
            }),
            makeTrial({
                agent: "agent-b",
                taskId: "task-1",
                passed: true,
                timings: timed(500),
                agentOutcome: makeOutcome({ costUsd: 0.005, costSource: "reported" }),
            }),
        ],
        {
            id: "base-run",
            suiteFingerprint: "suite-fingerprint-a",
            tasks: suiteTasks,
            durationMs: 5000,
            evalforgeVersion: "0.2.0",
        },
    );
    const candidate = suiteRun(
        [
            makeTrial({
                agent: "agent-a",
                taskId: "task-1",
                passed: true,
                timings: timed(800),
                agentOutcome: makeOutcome({ costUsd: 0.015, costSource: "reported" }),
            }),
            makeTrial({
                agent: "agent-a",
                taskId: "task-2",
                passed: true,
                timings: timed(1200),
                agentOutcome: makeOutcome({ costUsd: 0.01, costSource: "estimated" }),
            }),
            makeTrial({
                agent: "agent-b",
                taskId: "task-1",
                passed: false,
                timings: timed(700),
                agentOutcome: makeOutcome({ costUsd: 0.005, costSource: "reported" }),
            }),
            makeTrial({
                agent: "agent-b",
                taskId: "task-2",
                passed: true,
                timings: timed(300),
                agentOutcome: makeOutcome({ costUsd: 0.001, costSource: "reported" }),
            }),
        ],
        {
            id: "candidate-run",
            suiteFingerprint: "suite-fingerprint-a",
            tasks: suiteTasks,
            durationMs: 4000,
            evalforgeVersion: "0.2.1",
        },
    );

    it("computes deltas, per-agent metrics and per-task statuses for the same suite", () => {
        const comparison = compareRuns(base, candidate);
        expect(comparison).toMatchObject({
            baseId: "base-run",
            candidateId: "candidate-run",
            baseVersion: "0.2.0",
            candidateVersion: "0.2.1",
            suiteCompatibility: "match",
            benchmarkChanged: false,
            baseSuiteFingerprint: "suite-fingerprint-a",
            candidateSuiteFingerprint: "suite-fingerprint-a",
            taskChanges: [],
        });
        expect(comparison.base).toMatchObject({
            totalTrials: 3,
            passedTrials: 2,
            avgAgentDurationMs: 3500 / 3,
            costAvailable: true,
            costCoverage: { withCost: 3, total: 3, rate: 1 },
            reportedCost: 0.025,
            estimatedCost: 0.01,
            totalCostUsd: 0.035,
        });
        expect(comparison.candidate).toMatchObject({
            totalTrials: 4,
            passedTrials: 3,
            avgAgentDurationMs: 3000 / 4,
            durationMs: 4000,
            costAvailable: true,
            costCoverage: { withCost: 4, total: 4, rate: 1 },
            reportedCost: 0.021,
            estimatedCost: 0.01,
            totalCostUsd: 0.031,
        });
        expect(comparison.candidate.totalCostUsd).toBeCloseTo(0.031, 9);
        expect(comparison.deltaPassRate).toBeCloseTo(3 / 4 - 2 / 3, 4);
        expect(comparison.deltaDurationMs).toBe(-1000);
        expect(comparison.deltaCostUsd).toBeCloseTo(0.031 - 0.035, 8);

        const agentA = comparison.agents.find((row) => row.agent === "agent-a")!;
        expect(agentA.base).toMatchObject({
            trials: 2,
            passed: 1,
            passRate: 0.5,
            avgDurationMs: 1000,
            avgAgentDurationMs: 1500,
            totalCostUsd: 0.03,
            costAvailable: true,
            costCoverage: { withCost: 2, total: 2, rate: 1 },
            reportedCost: 0.02,
            estimatedCost: 0.01,
        });
        expect(agentA.candidate).toMatchObject({
            trials: 2,
            passed: 2,
            passRate: 1,
            avgDurationMs: 1000,
            avgAgentDurationMs: 1000,
            totalCostUsd: 0.025,
        });

        const agentB = comparison.agents.find((row) => row.agent === "agent-b")!;
        expect(agentB.base.passRate).toBe(1);
        expect(agentB.candidate.passRate).toBe(0.5);

        // Ordenado por pass rate del candidato: agent-a (1.0) antes que agent-b (0.5).
        expect(comparison.agents.map((row) => row.agent)).toEqual(["agent-a", "agent-b"]);

        const taskStatus = new Map(
            comparison.tasks.map((row) => [`${row.agent}/${row.taskId}`, row.status]),
        );
        expect(taskStatus.get("agent-a/task-1")).toBe("same");
        expect(taskStatus.get("agent-a/task-2")).toBe("improved");
        expect(taskStatus.get("agent-b/task-1")).toBe("regressed");
        expect(taskStatus.get("agent-b/task-2")).toBe("added");
        expect(comparison.regressions.map((row) => `${row.agent}/${row.taskId}`)).toEqual([
            "agent-b/task-1",
        ]);
        expect(comparison.improvements.map((row) => `${row.agent}/${row.taskId}`)).toEqual([
            "agent-a/task-2",
        ]);
    });

    it("formats a human comparison with cost coverage, regressions, improvements and added tasks", () => {
        const comparison = compareRuns(base, candidate);
        const text = stripAnsi(formatComparison(comparison));
        expect(text).toContain("Compare base-run → candidate-run");
        expect(text).not.toContain("Benchmark changed");
        expect(text).not.toContain("Suite compatibility unverified");
        expect(text).toContain("Overall");
        expect(text).toContain("66.7% (2/3) → 75.0% (3/4)");
        expect(text).toContain("+8.3 pts");
        expect(text).toContain("duration 5.0s → 4.0s (-1.0s)");
        expect(text).toContain("cost $0.04 (3/3) → $0.03 (4/4) (-$0.0040)");
        expect(text).toContain("Cost coverage");
        expect(text).toContain("2/2 → 2/2");
        expect(text).toContain("Regressions");
        expect(text).toContain("agent-b · task-1: 100.0% (1/1) → 0.0% (0/1)");
        expect(text).toContain("Improvements");
        expect(text).toContain("agent-a · task-2: 0.0% (0/1) → 100.0% (1/1)");
        expect(text).toContain("Added: agent-b · task-2");
        expect(text).toContain("1.5s → 1.0s"); // agent-a 1500ms → 1000ms
        expect(text).toContain("-500ms");
    });

    it("flags changed suites and compares only common unmodified tasks", () => {
        const baseTasks = [
            taskDef("task-keep"),
            taskDef("task-mod"),
            taskDef("task-old"),
        ];
        const candidateTasks = [
            taskDef("task-keep"),
            taskDef("task-mod", {
                prompt: "Do the modified task.",
                checks: [{ name: "tests", command: "npm run test:all" }],
            }),
            taskDef("task-new"),
        ];
        const changedBase = suiteRun(
            [
                makeTrial({ agent: "agent-a", taskId: "task-keep", passed: true }),
                makeTrial({ agent: "agent-a", taskId: "task-mod", passed: false }),
                makeTrial({ agent: "agent-a", taskId: "task-old", passed: true }),
            ],
            { id: "base-changed", suiteFingerprint: "suite-base", tasks: baseTasks },
        );
        const changedCandidate = suiteRun(
            [
                makeTrial({ agent: "agent-a", taskId: "task-keep", passed: false }),
                makeTrial({ agent: "agent-a", taskId: "task-mod", passed: true }),
                makeTrial({ agent: "agent-a", taskId: "task-new", passed: true }),
            ],
            { id: "candidate-changed", suiteFingerprint: "suite-candidate", tasks: candidateTasks },
        );

        const comparison = compareRuns(changedBase, changedCandidate);
        expect(comparison.suiteCompatibility).toBe("mismatch");
        expect(comparison.benchmarkChanged).toBe(true);
        expect(comparison.taskChanges).toEqual([
            {
                taskId: "task-mod",
                name: "Task task-mod",
                status: "modified",
                changedFields: ["prompt", "checks"],
            },
            { taskId: "task-new", name: "Task task-new", status: "added" },
            { taskId: "task-old", name: "Task task-old", status: "removed" },
        ]);
        // Only the common, unmodified task is compared per task.
        expect(comparison.tasks.map((row) => `${row.agent}/${row.taskId}:${row.status}`)).toEqual([
            "agent-a/task-keep:regressed",
        ]);
        expect(comparison.regressions.map((row) => row.taskId)).toEqual(["task-keep"]);
        expect(comparison.improvements).toEqual([]);
        // Overall delta is still reported for information, but flagged as not comparable.
        expect(comparison.deltaPassRate).toBe(0);

        const text = stripAnsi(formatComparison(comparison));
        expect(text).toContain("Benchmark changed:");
        expect(text).toContain("suite fingerprints differ");
        expect(text).toContain("base suite      suite-base");
        expect(text).toContain("candidate suite suite-cand");
        expect(text).toContain("Overall (not comparable)");
        expect(text).toContain("Task changes");
        expect(text).toContain("Added tasks: task-new");
        expect(text).toContain("Removed tasks: task-old");
        expect(text).toContain("Modified tasks: task-mod (prompt, checks)");
        expect(text).toContain("Regressions (comparable tasks)");
        expect(text).toContain("agent-a · task-keep: 100.0% (1/1) → 0.0% (0/1)");
        expect(text).not.toContain("agent-a · task-mod:");
        expect(text).not.toContain("agent-a · task-new:");
        expect(text).not.toContain("Improvements");
    });

    it("marks changed suites even when task definitions are identical", () => {
        const tasks = [taskDef("task-1")];
        const left = suiteRun([makeTrial({ agent: "a", taskId: "task-1", passed: true })], {
            id: "left",
            suiteFingerprint: "suite-left",
            tasks,
        });
        const right = suiteRun([makeTrial({ agent: "a", taskId: "task-1", passed: false })], {
            id: "right",
            suiteFingerprint: "suite-right",
            tasks,
        });
        const comparison = compareRuns(left, right);
        expect(comparison.suiteCompatibility).toBe("mismatch");
        expect(comparison.benchmarkChanged).toBe(true);
        expect(comparison.taskChanges).toEqual([]);
        expect(comparison.regressions.map((row) => row.taskId)).toEqual(["task-1"]);
    });

    it("treats legacy runs without fingerprints as unverified and detects task changes", () => {
        const legacyBase = suiteRun(
            [
                makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1000 }),
                makeTrial({ agent: "noop", taskId: "old", passed: true, durationMs: 1000 }),
            ],
            { id: "legacy-base", includeManifest: false },
        );
        const legacyCandidate = suiteRun(
            [
                makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1200 }),
                makeTrial({ agent: "noop", taskId: "new", passed: true, durationMs: 1200 }),
            ],
            { id: "legacy-candidate", includeManifest: false },
        );
        const sameTaskCandidate = suiteRun(
            [makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1200 })],
            { id: "legacy-same", includeManifest: false },
        );

        const same = compareRuns(legacyBase, suiteRun(
            [
                makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1200 }),
                makeTrial({ agent: "noop", taskId: "old", passed: true, durationMs: 1000 }),
            ],
            { id: "legacy-same-tasks", includeManifest: false },
        ));
        expect(same.suiteCompatibility).toBe("unknown");
        expect(same.benchmarkChanged).toBe(false);
        expect(same.taskChanges).toEqual([]);
        expect(same.base.avgAgentDurationMs).toBeNull();
        expect(same.candidate.avgAgentDurationMs).toBeNull();
        expect(same.regressions).toEqual([]);
        expect(same.improvements).toEqual([]);
        const sameText = stripAnsi(formatComparison(same));
        expect(sameText).toContain("Suite compatibility unverified");
        expect(sameText).toContain("No regressions detected.");
        expect(sameText).toContain("— → —");
        expect(sameText).toContain("cost — (0/2) → — (0/2) (—)");

        const changed = compareRuns(legacyBase, legacyCandidate);
        expect(changed.suiteCompatibility).toBe("unknown");
        expect(changed.benchmarkChanged).toBe(true);
        expect(changed.taskChanges).toEqual([
            { taskId: "new", name: "new", status: "added" },
            { taskId: "old", name: "old", status: "removed" },
        ]);
        expect(changed.tasks.map((row) => `${row.taskId}:${row.status}`)).toEqual(["t:same"]);
        const changedText = stripAnsi(formatComparison(changed));
        expect(changedText).toContain("Task definitions changed between the runs");

        const legacyUnchangedV1 = compareRuns(
            makeRun([makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1000 })], {
                id: "legacy-v1",
            }),
            makeRun([makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1200 })], {
                id: "legacy-v1-candidate",
            }),
        );
        expect(legacyUnchangedV1.suiteCompatibility).toBe("unknown");
        expect(legacyUnchangedV1.benchmarkChanged).toBe(false);
        expect(legacyUnchangedV1.regressions).toEqual([]);
        expect(stripAnsi(formatComparison(legacyUnchangedV1))).toContain(
            "0.0% (0/1) → 0.0% (0/1)",
        );
        expect(sameTaskCandidate.id).toBe("legacy-same");
    });

    it("handles legacy v2 runs with task definitions and modified tasks", () => {
        const v2 = (id: string, tasks: RunManifestTask[], passed: boolean) =>
            makeRun([makeTrial({ agent: "a", taskId: "t", passed })], {
                id,
                schemaVersion: 2,
                manifest: manifestWith(tasks),
            });
        const comparison = compareRuns(
            v2("base-v2", [taskDef("t")], true),
            v2("cand-v2", [taskDef("t", { setup: ["npm ci"] })], false),
        );
        expect(comparison.suiteCompatibility).toBe("unknown");
        expect(comparison.benchmarkChanged).toBe(true);
        expect(comparison.taskChanges).toEqual([
            {
                taskId: "t",
                name: "Task t",
                status: "modified",
                changedFields: ["setup"],
            },
        ]);
        expect(comparison.tasks).toEqual([]);
    });

    it("does not sum unknown costs as zero and distinguishes zero from unknown", () => {
        const zeroCost = suiteRun(
            [
                makeTrial({
                    agent: "agent-z",
                    taskId: "task-1",
                    passed: true,
                    agentOutcome: makeOutcome({ costUsd: 0, costSource: "reported" }),
                }),
            ],
            { id: "zero-cost", suiteFingerprint: "suite-cost", tasks: [taskDef("task-1")] },
        );
        const unknownCost = suiteRun(
            [
                makeTrial({
                    agent: "agent-z",
                    taskId: "task-1",
                    passed: true,
                    agentOutcome: makeOutcome(),
                }),
            ],
            { id: "unknown-cost", suiteFingerprint: "suite-cost", tasks: [taskDef("task-1")] },
        );
        const partialCost = suiteRun(
            [
                makeTrial({
                    agent: "agent-z",
                    taskId: "task-1",
                    passed: true,
                    agentOutcome: makeOutcome({
                        costUsd: 0.02,
                        costSource: "estimated",
                    }),
                }),
                makeTrial({
                    agent: "agent-z",
                    taskId: "task-1",
                    trial: 2,
                    passed: false,
                    agentOutcome: makeOutcome(),
                }),
            ],
            { id: "partial-cost", suiteFingerprint: "suite-cost", tasks: [taskDef("task-1")] },
        );

        const zero = compareRuns(zeroCost, zeroCost);
        expect(zero.base).toMatchObject({
            costAvailable: true,
            costCoverage: { withCost: 1, total: 1, rate: 1 },
            reportedCost: 0,
            estimatedCost: null,
            totalCostUsd: 0,
        });
        expect(zero.deltaCostUsd).toBe(0);
        const zeroText = stripAnsi(formatComparison(zero));
        expect(zeroText).toContain("cost $0.00 (1/1) → $0.00 (1/1) ($0.00)");

        const unknown = compareRuns(unknownCost, unknownCost);
        expect(unknown.base).toMatchObject({
            costAvailable: false,
            costCoverage: { withCost: 0, total: 1, rate: 0 },
            reportedCost: null,
            estimatedCost: null,
            totalCostUsd: null,
        });
        expect(unknown.deltaCostUsd).toBeNull();
        expect(unknown.agents[0].base.totalCostUsd).toBeNull();
        const unknownText = stripAnsi(formatComparison(unknown));
        expect(unknownText).toContain("cost — (0/1) → — (0/1) (—)");
        expect(unknownText).toMatch(/agent-z\s+100\.0% \(1\/1\)\s+100\.0% \(1\/1\)\s+0\.0 pts.*—\s+0\/1 → 0\/1/);

        const mixed = compareRuns(unknownCost, zeroCost);
        expect(mixed.base.costAvailable).toBe(false);
        expect(mixed.candidate.costAvailable).toBe(true);
        expect(mixed.deltaCostUsd).toBeNull();
        const mixedText = stripAnsi(formatComparison(mixed));
        expect(mixedText).toContain("cost — (0/1) → $0.00 (1/1) (—)");

        const partial = compareRuns(partialCost, unknownCost);
        expect(partial.base).toMatchObject({
            costAvailable: true,
            costCoverage: { withCost: 1, total: 2, rate: 0.5 },
            reportedCost: null,
            estimatedCost: 0.02,
            totalCostUsd: 0.02,
        });
        expect(partial.base.totalCostUsd).toBeCloseTo(0.02, 6);
        expect(partial.deltaCostUsd).toBeNull();
        expect(stripAnsi(formatComparison(partial))).toContain("$0.02 (1/2)");
    });

    it("marks tasks removed from the candidate run and handles empty runs", () => {
        const empty = makeRun([], { id: "empty", durationMs: 10 });
        const comparison = compareRuns(base, empty);
        expect(comparison.suiteCompatibility).toBe("unknown");
        expect(comparison.benchmarkChanged).toBe(true);
        expect(comparison.taskChanges.map((change) => change.status)).toEqual(["removed", "removed"]);
        expect(comparison.tasks).toEqual([]);
        expect(comparison.deltaPassRate).toBeCloseTo(-2 / 3, 4);
        const text = stripAnsi(formatComparison(comparison));
        expect(text).toContain("Removed tasks: task-1, task-2");

        const bothEmpty = compareRuns(makeRun([]), makeRun([]));
        expect(bothEmpty.base.passRate).toBe(0);
        expect(bothEmpty.base.costAvailable).toBe(false);
        expect(bothEmpty.agents).toEqual([]);
        expect(stripAnsi(formatComparison(bothEmpty))).toContain("No regressions detected.");
    });
});

describe("compareRuns with deferred attempts", () => {
    it("excludes deferred trials from metrics, agent sides and per-task rollups", () => {
        const tasks = [taskDef("task-1"), taskDef("task-2")];
        const deferred = makeTrial({
            agent: "agent-a",
            taskId: "task-2",
            passed: false,
            status: "deferred",
            error: "Quota/rate limit",
            timings: timed(99_000),
            agentOutcome: makeOutcome({
                status: "error",
                error: "429",
                costUsd: 9,
                tokens: { inputTokens: 900_000, outputTokens: 900_000 },
            }),
        });
        const scored = [
            makeTrial({
                agent: "agent-a",
                taskId: "task-1",
                passed: true,
                timings: timed(1000),
                agentOutcome: makeOutcome({ costUsd: 0.02, costSource: "reported" }),
            }),
            makeTrial({
                agent: "agent-z",
                taskId: "task-1",
                passed: false,
                timings: timed(2000),
                agentOutcome: makeOutcome({ costUsd: 0.01, costSource: "reported" }),
            }),
        ];
        const clean = suiteRun(scored, {
            id: "clean",
            suiteFingerprint: "suite-clean",
            tasks,
        });
        const dirty = suiteRun([...scored, deferred], {
            id: "dirty",
            suiteFingerprint: "suite-clean",
            tasks,
            deferredAttempts: [deferred],
        });
        const comparison = compareRuns(clean, dirty);
        expect(comparison.candidate).toEqual(comparison.base);
        expect(comparison.base).toMatchObject({
            totalTrials: 2,
            passedTrials: 1,
            passRate: 0.5,
            totalCostUsd: 0.03,
        });
        expect(comparison.agents.map((row) => row.agent)).toEqual(["agent-a", "agent-z"]);
        for (const row of comparison.agents) {
            expect(row.candidate).toEqual(row.base);
        }
        // task-2 only has a deferred attempt, so it is not reported as a scored task at all.
        expect(comparison.tasks.map((task) => `${task.agent}/${task.taskId}`)).toEqual([
            "agent-a/task-1",
            "agent-z/task-1",
        ]);
        // Adding a deferred-only agent does not invent an agent row either.
        const extra = makeTrial({
            agent: "quota-agent",
            taskId: "task-1",
            passed: false,
            status: "deferred",
            error: "Quota/rate limit",
            agentOutcome: makeOutcome({ status: "error", error: "quota" }),
        });
        const withExtra = suiteRun([...scored, extra], {
            id: "extra",
            suiteFingerprint: "suite-clean",
            tasks,
            agents: ["agent-a", "agent-z", "quota-agent"],
        });
        const noExtra = suiteRun(scored, {
            id: "no-extra",
            suiteFingerprint: "suite-clean",
            tasks,
            agents: ["agent-a", "agent-z", "quota-agent"],
        });
        const extraComparison = compareRuns(noExtra, withExtra);
        expect(extraComparison.agents.map((row) => row.agent)).toEqual(["agent-a", "agent-z"]);
        expect(extraComparison.candidate).toEqual(compareRuns(noExtra, noExtra).base);
    });
});
