import { summarizeCost } from "./cost.js";
import { isDeferredTrial, type AgentSummary, type RunSummary, type TrialResult } from "./types.js";

function round4(value: number): number {
    return Math.round(value * 10_000) / 10_000;
}

/**
 * Probabilidad de que al menos 1 de k intentos acierte, dado que c de n intentos acertaron.
 * Estimador insesgado: 1 - C(n - c, k) / C(n, k), calculado como producto para evitar overflow.
 */
export function passAtK(n: number, c: number, k: number): number {
    if (k <= 0 || k > n) {
        return 0;
    }
    if (n - c < k) {
        return 1;
    }
    let fail = 1;
    for (let i = 0; i < k; i++) {
        fail *= (n - c - i) / (n - i);
    }
    return 1 - fail;
}

/** Serie pass@1..pass@maxN promediada sobre las tareas que tienen al menos k trials. */
export function computePassAtK(trials: TrialResult[]): number[] {
    const byTask = new Map<string, { total: number; passed: number }>();
    for (const trial of trials) {
        if (isDeferredTrial(trial)) {
            continue;
        }
        const bucket = byTask.get(trial.taskId) ?? { total: 0, passed: 0 };
        bucket.total += 1;
        if (trial.passed) {
            bucket.passed += 1;
        }
        byTask.set(trial.taskId, bucket);
    }
    const maxTrials = Math.max(0, ...[...byTask.values()].map((bucket) => bucket.total));
    const series: number[] = [];
    for (let k = 1; k <= maxTrials; k++) {
        const buckets = [...byTask.values()].filter((bucket) => bucket.total >= k);
        const average =
            buckets.length > 0
                ? buckets.reduce((sum, bucket) => sum + passAtK(bucket.total, bucket.passed, k), 0) /
                  buckets.length
                : 0;
        series.push(round4(average));
    }
    return series;
}

export function summarizeResults(results: TrialResult[], durationMs: number): RunSummary {
    // Deferred attempts (quota/rate limit) are not scored: never FAIL, never in the denominator.
    const scored = results.filter((trial) => !isDeferredTrial(trial));
    const agents = new Map<string, AgentSummary>();
    const trialsByAgent = new Map<string, TrialResult[]>();

    for (const trial of scored) {
        let entry = agents.get(trial.agent);
        if (!entry) {
            entry = {
                agent: trial.agent,
                trials: 0,
                passed: 0,
                passRate: 0,
                avgDurationMs: 0,
                totalDurationMs: 0,
                inputTokens: 0,
                outputTokens: 0,
                errors: 0,
                passAtK: [],
                ...summarizeCost([]),
            };
            agents.set(trial.agent, entry);
            trialsByAgent.set(trial.agent, []);
        }
        trialsByAgent.get(trial.agent)!.push(trial);
        entry.trials += 1;
        if (trial.passed) {
            entry.passed += 1;
        }
        entry.totalDurationMs += trial.durationMs;
        entry.inputTokens += trial.agentOutcome?.tokens?.inputTokens ?? 0;
        entry.outputTokens += trial.agentOutcome?.tokens?.outputTokens ?? 0;
        const failedOutcome =
            trial.agentOutcome !== undefined && trial.agentOutcome.status !== "completed";
        const harnessError =
            trial.agentOutcome === undefined && trial.error !== undefined && trial.error.length > 0;
        if (failedOutcome || harnessError) {
            entry.errors += 1;
        }
    }

    const agentSummaries = [...agents.values()].map((entry) => {
        const agentTrials = trialsByAgent.get(entry.agent) ?? [];
        const timed = agentTrials.filter((trial) => trial.timings !== undefined);
        const avgAgentDurationMs =
            timed.length > 0
                ? Math.round(
                      timed.reduce((sum, trial) => sum + (trial.timings?.agentMs ?? 0), 0) /
                          timed.length,
                  )
                : undefined;
        const cost = summarizeCost(agentTrials);
        return {
            ...entry,
            ...cost,
            passRate: entry.trials > 0 ? round4(entry.passed / entry.trials) : 0,
            avgDurationMs: entry.trials > 0 ? Math.round(entry.totalDurationMs / entry.trials) : 0,
            ...(avgAgentDurationMs !== undefined ? { avgAgentDurationMs } : {}),
            passAtK: computePassAtK(agentTrials),
        };
    });

    const totalTrials = scored.length;
    const passedTrials = scored.filter((trial) => trial.passed).length;

    return {
        ...summarizeCost(scored),
        totalTrials,
        passedTrials,
        passRate: totalTrials > 0 ? round4(passedTrials / totalTrials) : 0,
        durationMs,
        agents: agentSummaries,
    };
}
