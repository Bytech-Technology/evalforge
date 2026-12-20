import type { CostSummary, TrialResult } from "./types.js";

export interface TrialCost {
    amount: number;
    source: "reported" | "estimated";
}

function round6(value: number): number {
    return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Resolves the cost of one trial. A finite, non-negative `costUsd` is available cost (including a
 * real zero); `undefined`, NaN, infinite or negative values are unknown and never treated as zero.
 * Outcomes without `costSource` are treated as reported values, matching runs saved before the
 * source was recorded.
 */
export function trialCost(trial: TrialResult): TrialCost | null {
    const raw = trial.agentOutcome?.costUsd;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
        return null;
    }
    return {
        amount: raw,
        source: trial.agentOutcome?.costSource === "estimated" ? "estimated" : "reported",
    };
}

/** Aggregates costs over trials without counting unknown values as zero. */
export function summarizeCost(trials: TrialResult[]): CostSummary {
    let withCost = 0;
    let reported = 0;
    let hasReported = false;
    let estimated = 0;
    let hasEstimated = false;

    for (const trial of trials) {
        const cost = trialCost(trial);
        if (!cost) {
            continue;
        }
        withCost += 1;
        if (cost.source === "estimated") {
            hasEstimated = true;
            estimated += cost.amount;
        } else {
            hasReported = true;
            reported += cost.amount;
        }
    }

    const total = trials.length;
    const costAvailable = withCost > 0;
    const reportedCost = hasReported ? round6(reported) : null;
    const estimatedCost = hasEstimated ? round6(estimated) : null;

    return {
        costAvailable,
        costCoverage: {
            withCost,
            total,
            rate: total > 0 ? Math.round((withCost / total) * 10_000) / 10_000 : 0,
        },
        reportedCost,
        estimatedCost,
        totalCostUsd: costAvailable ? round6(reported + estimated) : null,
    };
}
