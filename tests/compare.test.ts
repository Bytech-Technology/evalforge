import { describe, expect, it } from "vitest";
import { compareRuns } from "../src/core/compare.js";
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

describe("compareRuns", () => {
    const base = makeRun(
        [
            makeTrial({
                agent: "agent-a",
                taskId: "task-1",
                passed: true,
                timings: timed(1000),
                agentOutcome: makeOutcome({ costUsd: 0.02 }),
            }),
            makeTrial({
                agent: "agent-a",
                taskId: "task-2",
                passed: false,
                timings: timed(2000),
                agentOutcome: makeOutcome({ costUsd: 0.01 }),
            }),
            makeTrial({
                agent: "agent-b",
                taskId: "task-1",
                passed: true,
                timings: timed(500),
                agentOutcome: makeOutcome({ costUsd: 0.005 }),
            }),
        ],
        { id: "base-run", schemaVersion: 2, durationMs: 5000, evalforgeVersion: "0.2.0" },
    );
    const candidate = makeRun(
        [
            makeTrial({
                agent: "agent-a",
                taskId: "task-1",
                passed: true,
                timings: timed(800),
                agentOutcome: makeOutcome({ costUsd: 0.015 }),
            }),
            makeTrial({
                agent: "agent-a",
                taskId: "task-2",
                passed: true,
                timings: timed(1200),
                agentOutcome: makeOutcome({ costUsd: 0.01 }),
            }),
            makeTrial({
                agent: "agent-b",
                taskId: "task-1",
                passed: false,
                timings: timed(700),
                agentOutcome: makeOutcome({ costUsd: 0.005 }),
            }),
            makeTrial({
                agent: "agent-b",
                taskId: "task-3",
                passed: true,
                timings: timed(300),
                agentOutcome: makeOutcome({ costUsd: 0.001 }),
            }),
        ],
        { id: "candidate-run", schemaVersion: 2, durationMs: 4000, evalforgeVersion: "0.2.1" },
    );

    it("computes deltas, per-agent metrics and per-task statuses", () => {
        const comparison = compareRuns(base, candidate);
        expect(comparison).toMatchObject({
            baseId: "base-run",
            candidateId: "candidate-run",
            baseVersion: "0.2.0",
            candidateVersion: "0.2.1",
        });
        expect(comparison.base).toMatchObject({
            totalTrials: 3,
            passedTrials: 2,
            avgAgentDurationMs: 3500 / 3,
        });
        expect(comparison.candidate).toMatchObject({
            totalTrials: 4,
            passedTrials: 3,
            avgAgentDurationMs: 3000 / 4,
            durationMs: 4000,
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
            costUsd: 0.03,
        });
        expect(agentA.candidate).toMatchObject({
            trials: 2,
            passed: 2,
            passRate: 1,
            avgDurationMs: 1000,
            avgAgentDurationMs: 1000,
            costUsd: 0.025,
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
        expect(taskStatus.get("agent-b/task-3")).toBe("added");
        expect(comparison.regressions.map((row) => `${row.agent}/${row.taskId}`)).toEqual([
            "agent-b/task-1",
        ]);
        expect(comparison.improvements.map((row) => `${row.agent}/${row.taskId}`)).toEqual([
            "agent-a/task-2",
        ]);
    });

    it("formats a human comparison with regressions, improvements and added tasks", () => {
        const comparison = compareRuns(base, candidate);
        const text = stripAnsi(formatComparison(comparison));
        expect(text).toContain("Compare base-run → candidate-run");
        expect(text).toContain("Overall");
        expect(text).toContain("66.7% (2/3) → 75.0% (3/4)");
        expect(text).toContain("+8.3 pts");
        expect(text).toContain("duration 5.0s → 4.0s (-1.0s)");
        expect(text).toContain("cost $0.03 → $0.03 (-$0.0040)");
        expect(text).toContain("Regressions");
        expect(text).toContain("agent-b · task-1: 100.0% (1/1) → 0.0% (0/1)");
        expect(text).toContain("Improvements");
        expect(text).toContain("agent-a · task-2: 0.0% (0/1) → 100.0% (1/1)");
        expect(text).toContain("Added: agent-b · task-3");
        expect(text).toContain("1.5s → 1.0s"); // agent-a 1500ms → 1000ms
        expect(text).toContain("-500ms");
    });

    it("handles legacy runs without timings and reports no regressions", () => {
        const legacyBase = makeRun(
            [makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1000 })],
            { id: "legacy-base" },
        );
        const legacyCandidate = makeRun(
            [makeTrial({ agent: "noop", taskId: "t", passed: false, durationMs: 1200 })],
            { id: "legacy-candidate" },
        );
        const comparison = compareRuns(legacyBase, legacyCandidate);
        expect(comparison.base.avgAgentDurationMs).toBeNull();
        expect(comparison.candidate.avgAgentDurationMs).toBeNull();
        expect(comparison.regressions).toEqual([]);
        expect(comparison.improvements).toEqual([]);

        const text = stripAnsi(formatComparison(comparison));
        expect(text).toContain("No regressions detected.");
        expect(text).toContain("— → —");
        expect(text).toContain("0.0% (0/1) → 0.0% (0/1)");
        expect(text).toContain("0.0 pts");
    });

    it("marks tasks removed from the candidate run and handles empty runs", () => {
        const candidate = makeRun([], { id: "empty", durationMs: 10 });
        const comparison = compareRuns(base, candidate);
        expect(comparison.tasks.every((row) => row.status === "removed")).toBe(true);
        expect(comparison.deltaPassRate).toBeCloseTo(-2 / 3, 4);
        const text = stripAnsi(formatComparison(comparison));
        expect(text).toContain("Removed:");

        const bothEmpty = compareRuns(makeRun([]), makeRun([]));
        expect(bothEmpty.base.passRate).toBe(0);
        expect(bothEmpty.agents).toEqual([]);
        expect(stripAnsi(formatComparison(bothEmpty))).toContain("No regressions detected.");
    });
});
