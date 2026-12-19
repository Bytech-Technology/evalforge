import type { RunResult, TrialResult } from "./types.js";

export interface CompareMetrics {
    totalTrials: number;
    passedTrials: number;
    passRate: number;
    durationMs: number;
    totalCostUsd: number;
    avgAgentDurationMs: number | null;
}

export interface AgentSideMetrics {
    trials: number;
    passed: number;
    passRate: number;
    avgDurationMs: number;
    avgAgentDurationMs: number | null;
    costUsd: number;
}

export interface AgentCompareRow {
    agent: string;
    base: AgentSideMetrics;
    candidate: AgentSideMetrics;
}

export interface TaskCompareRow {
    agent: string;
    taskId: string;
    basePassed: number;
    baseTrials: number;
    baseRate: number;
    candidatePassed: number;
    candidateTrials: number;
    candidateRate: number;
    status: "improved" | "regressed" | "same" | "added" | "removed";
}

export interface RunComparison {
    baseId: string;
    candidateId: string;
    baseVersion: string;
    candidateVersion: string;
    base: CompareMetrics;
    candidate: CompareMetrics;
    deltaPassRate: number;
    deltaDurationMs: number;
    deltaCostUsd: number;
    agents: AgentCompareRow[];
    tasks: TaskCompareRow[];
    regressions: TaskCompareRow[];
    improvements: TaskCompareRow[];
}

const EPSILON = 1e-9;

function round4(value: number): number {
    return Math.round(value * 10_000) / 10_000;
}

function sideMetrics(run: RunResult): CompareMetrics {
    const total = run.results.length;
    const passed = run.results.filter((trial) => trial.passed).length;
    const timed = run.results.filter((trial) => trial.timings !== undefined);
    const totalCostUsd = run.results.reduce(
        (sum, trial) => sum + (trial.agentOutcome?.costUsd ?? 0),
        0,
    );
    return {
        totalTrials: total,
        passedTrials: passed,
        passRate: total > 0 ? passed / total : 0,
        durationMs: run.durationMs,
        totalCostUsd,
        avgAgentDurationMs:
            timed.length > 0
                ? timed.reduce((sum, trial) => sum + (trial.timings?.agentMs ?? 0), 0) /
                  timed.length
                : null,
    };
}

function agentSide(trials: TrialResult[]): AgentSideMetrics {
    const total = trials.length;
    const passed = trials.filter((trial) => trial.passed).length;
    const timed = trials.filter((trial) => trial.timings !== undefined);
    return {
        trials: total,
        passed,
        passRate: total > 0 ? passed / total : 0,
        avgDurationMs:
            total > 0
                ? trials.reduce((sum, trial) => sum + trial.durationMs, 0) / total
                : 0,
        avgAgentDurationMs:
            timed.length > 0
                ? timed.reduce((sum, trial) => sum + (trial.timings?.agentMs ?? 0), 0) /
                  timed.length
                : null,
        costUsd: trials.reduce((sum, trial) => sum + (trial.agentOutcome?.costUsd ?? 0), 0),
    };
}

/** Compara dos runs guardados: métricas globales, por agente y por agente+tarea. */
export function compareRuns(base: RunResult, candidate: RunResult): RunComparison {
    const baseMetrics = sideMetrics(base);
    const candidateMetrics = sideMetrics(candidate);

    const agentNames = [
        ...new Set([
            ...(base.agents ?? []),
            ...base.results.map((trial) => trial.agent),
            ...(candidate.agents ?? []),
            ...candidate.results.map((trial) => trial.agent),
        ]),
    ];
    const agents: AgentCompareRow[] = agentNames
        .map((agent) => ({
            agent,
            base: agentSide(base.results.filter((trial) => trial.agent === agent)),
            candidate: agentSide(candidate.results.filter((trial) => trial.agent === agent)),
        }))
        .sort(
            (a, b) =>
                b.candidate.passRate - a.candidate.passRate ||
                b.base.passRate - a.base.passRate ||
                a.agent.localeCompare(b.agent),
        );

    const bucket = (run: RunResult) => {
        const map = new Map<string, { agent: string; taskId: string; passed: number; trials: number }>();
        for (const trial of run.results) {
            const key = `${trial.agent}\u0000${trial.taskId}`;
            const item = map.get(key) ?? {
                agent: trial.agent,
                taskId: trial.taskId,
                passed: 0,
                trials: 0,
            };
            item.trials += 1;
            if (trial.passed) {
                item.passed += 1;
            }
            map.set(key, item);
        }
        return map;
    };
    const baseTasks = bucket(base);
    const candidateTasks = bucket(candidate);
    const keys = [...new Set([...baseTasks.keys(), ...candidateTasks.keys()])];
    const tasks: TaskCompareRow[] = keys
        .map((key) => {
            const left = baseTasks.get(key);
            const right = candidateTasks.get(key);
            const agent = right?.agent ?? left!.agent;
            const taskId = right?.taskId ?? left!.taskId;
            const baseTrials = left?.trials ?? 0;
            const candidateTrials = right?.trials ?? 0;
            const basePassed = left?.passed ?? 0;
            const candidatePassed = right?.passed ?? 0;
            const baseRate = baseTrials > 0 ? basePassed / baseTrials : 0;
            const candidateRate = candidateTrials > 0 ? candidatePassed / candidateTrials : 0;
            let status: TaskCompareRow["status"];
            if (baseTrials === 0) {
                status = "added";
            } else if (candidateTrials === 0) {
                status = "removed";
            } else if (candidateRate > baseRate + EPSILON) {
                status = "improved";
            } else if (candidateRate < baseRate - EPSILON) {
                status = "regressed";
            } else {
                status = "same";
            }
            return {
                agent,
                taskId,
                basePassed,
                baseTrials,
                baseRate,
                candidatePassed,
                candidateTrials,
                candidateRate,
                status,
            };
        })
        .sort((a, b) => a.agent.localeCompare(b.agent) || a.taskId.localeCompare(b.taskId));

    return {
        baseId: base.id,
        candidateId: candidate.id,
        baseVersion: base.evalforgeVersion,
        candidateVersion: candidate.evalforgeVersion,
        base: baseMetrics,
        candidate: candidateMetrics,
        deltaPassRate: round4(candidateMetrics.passRate - baseMetrics.passRate),
        deltaDurationMs: candidateMetrics.durationMs - baseMetrics.durationMs,
        deltaCostUsd: candidateMetrics.totalCostUsd - baseMetrics.totalCostUsd,
        agents,
        tasks,
        regressions: tasks.filter((task) => task.status === "regressed"),
        improvements: tasks.filter((task) => task.status === "improved"),
    };
}
