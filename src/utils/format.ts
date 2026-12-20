import type { CostSummary } from "../core/types.js";

export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) {
        return "0ms";
    }
    if (ms < 1000) {
        return `${Math.round(ms)}ms`;
    }
    if (ms < 60_000) {
        return `${(ms / 1000).toFixed(1)}s`;
    }
    const totalSeconds = Math.round(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

export function formatPercent(rate: number): string {
    if (!Number.isFinite(rate)) {
        return "0.0%";
    }
    return `${(rate * 100).toFixed(1)}%`;
}

export function formatUsd(value: number): string {
    if (!Number.isFinite(value) || value === 0) {
        return "$0.00";
    }
    return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

export function formatTokens(count: number): string {
    if (!Number.isFinite(count) || count <= 0) {
        return "0";
    }
    if (count < 1000) {
        return String(Math.round(count));
    }
    return `${(count / 1000).toFixed(1)}k`;
}

/** `withCost/total` trials that contributed a cost. */
export function formatCostCoverage(cost: CostSummary): string {
    return `${cost.costCoverage.withCost}/${cost.costCoverage.total}`;
}

/**
 * Cost plus coverage, e.g. `$0.01 (2/2)`. Unknown cost renders as `— (0/2)` and a real zero as
 * `$0.00 (2/2)` so the two cases are never confused. Partial coverage shows the sum of the trials
 * that do have cost next to the coverage ratio.
 */
export function formatCostValue(cost: CostSummary): string {
    if (!cost.costAvailable || cost.totalCostUsd === null) {
        return `— (${formatCostCoverage(cost)})`;
    }
    return `${formatUsd(cost.totalCostUsd)} (${formatCostCoverage(cost)})`;
}

/** Fecha UTC estable, independiente del locale de la máquina. */
export function formatUtc(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return iso;
    }
    const pad = (value: number): string => String(value).padStart(2, "0");
    return (
        `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
        `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`
    );
}
