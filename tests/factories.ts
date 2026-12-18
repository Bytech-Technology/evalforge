import type { AgentOutcome } from "../src/adapters/types.js";
import { summarizeResults } from "../src/core/stats.js";
import type { RunResult, TrialResult } from "../src/core/types.js";

type TrialOverrides = Partial<TrialResult> & { agent: string; taskId: string };

export function makeTrial(overrides: TrialOverrides): TrialResult {
    const passed = overrides.passed ?? true;
    const trial: TrialResult = {
        id: `${overrides.agent}__${overrides.taskId}__t${overrides.trial ?? 1}`,
        agent: overrides.agent,
        taskId: overrides.taskId,
        taskName: overrides.taskName ?? overrides.taskId,
        trial: overrides.trial ?? 1,
        passed,
        status: overrides.status ?? (passed ? "passed" : "failed"),
        checks: overrides.checks ?? [],
        diff: overrides.diff ?? null,
        durationMs: overrides.durationMs ?? 1000,
        startedAt: overrides.startedAt ?? "2026-01-01T00:00:00.000Z",
        finishedAt: overrides.finishedAt ?? "2026-01-01T00:00:01.000Z",
    };
    if (overrides.agentOutcome) {
        trial.agentOutcome = overrides.agentOutcome;
    }
    if (overrides.error) {
        trial.error = overrides.error;
    }
    if (overrides.timings) {
        trial.timings = overrides.timings;
    }
    if (overrides.sandboxPath) {
        trial.sandboxPath = overrides.sandboxPath;
    }
    return trial;
}

export function makeOutcome(overrides: Partial<AgentOutcome> = {}): AgentOutcome {
    return {
        status: "completed",
        durationMs: 900,
        exitCode: 0,
        transcript: "ok",
        ...overrides,
    };
}

export function makeRun(results: TrialResult[], overrides: Partial<RunResult> = {}): RunResult {
    const agents = [...new Set(results.map((trial) => trial.agent))];
    const taskIds = [...new Set(results.map((trial) => trial.taskId))];
    const durationMs = overrides.durationMs ?? 2500;
    const startedAt = overrides.startedAt ?? "2026-01-01T00:00:00.000Z";
    return {
        id: "20260101-000000-abcd",
        schemaVersion: 1,
        startedAt,
        finishedAt: new Date(Date.parse(startedAt) + durationMs).toISOString(),
        durationMs,
        evalforgeVersion: "0.1.0-test",
        trialsPerTask: 1,
        concurrency: 2,
        agents,
        tasks: taskIds.map((id) => ({ id, name: id, tags: [] })),
        results,
        summary: summarizeResults(results, durationMs),
        ...overrides,
    };
}
