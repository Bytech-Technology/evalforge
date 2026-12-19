import pc from "picocolors";
import type { RunComparison, TaskCompareRow } from "../core/compare.js";
import { formatDuration, formatPercent, formatUsd } from "../utils/format.js";
import { renderTable } from "./console.js";

function signedPoints(delta: number): string {
    const points = delta * 100;
    if (Math.abs(points) < 0.05) {
        return "0.0 pts";
    }
    return `${points > 0 ? "+" : "-"}${Math.abs(points).toFixed(1)} pts`;
}

function signedDuration(deltaMs: number): string {
    if (Math.abs(deltaMs) < 1) {
        return "0ms";
    }
    return `${deltaMs > 0 ? "+" : "-"}${formatDuration(Math.abs(deltaMs))}`;
}

function signedUsd(delta: number): string {
    if (Math.abs(delta) < 0.00005) {
        return "$0.00";
    }
    return `${delta > 0 ? "+" : "-"}${formatUsd(Math.abs(delta))}`;
}

function avgAgentTime(value: number | null): string {
    return value === null ? "—" : formatDuration(Math.round(value));
}

function taskLine(row: TaskCompareRow): string {
    return `  ${pc.bold(row.agent)} · ${row.taskId}: ${formatPercent(row.baseRate)} (${row.basePassed}/${row.baseTrials}) → ${formatPercent(row.candidateRate)} (${row.candidatePassed}/${row.candidateTrials})`;
}

/** Render en texto para `evalforge compare`. */
export function formatComparison(comparison: RunComparison): string {
    const { base, candidate } = comparison;
    const lines: string[] = [];
    lines.push(
        `${pc.bold("Compare")} ${comparison.baseId} ${pc.dim("→")} ${comparison.candidateId}`,
    );
    lines.push(
        `Overall  ${formatPercent(base.passRate)} (${base.passedTrials}/${base.totalTrials}) ${pc.dim("→")} ${formatPercent(candidate.passRate)} (${candidate.passedTrials}/${candidate.totalTrials})  ${signedPoints(comparison.deltaPassRate)}  ${pc.dim("·")}  duration ${formatDuration(base.durationMs)} → ${formatDuration(candidate.durationMs)} (${signedDuration(comparison.deltaDurationMs)})  ${pc.dim("·")}  cost ${formatUsd(base.totalCostUsd)} → ${formatUsd(candidate.totalCostUsd)} (${signedUsd(comparison.deltaCostUsd)})`,
    );
    lines.push("");

    const rows = comparison.agents.map((row) => [
        row.agent,
        `${formatPercent(row.base.passRate)} (${row.base.passed}/${row.base.trials})`,
        `${formatPercent(row.candidate.passRate)} (${row.candidate.passed}/${row.candidate.trials})`,
        signedPoints(row.candidate.passRate - row.base.passRate),
        `${avgAgentTime(row.base.avgAgentDurationMs)} → ${avgAgentTime(row.candidate.avgAgentDurationMs)}`,
        row.base.avgAgentDurationMs === null || row.candidate.avgAgentDurationMs === null
            ? "—"
            : signedDuration(row.candidate.avgAgentDurationMs - row.base.avgAgentDurationMs),
        signedUsd(row.candidate.costUsd - row.base.costUsd),
    ]);
    lines.push(
        renderTable(
            [
                "Agent",
                "Base pass",
                "Candidate pass",
                "Δ pass",
                "Avg agent time",
                "Δ agent time",
                "Δ cost",
            ],
            rows,
            ["left", "right", "right", "right", "right", "right", "right"],
        ),
    );

    lines.push("");
    if (comparison.regressions.length > 0) {
        lines.push(pc.bold(pc.red("Regressions")));
        for (const row of comparison.regressions) {
            lines.push(taskLine(row));
        }
    } else {
        lines.push(pc.dim("No regressions detected."));
    }
    if (comparison.improvements.length > 0) {
        lines.push(pc.bold(pc.green("Improvements")));
        for (const row of comparison.improvements) {
            lines.push(taskLine(row));
        }
    }
    const added = comparison.tasks.filter((row) => row.status === "added");
    if (added.length > 0) {
        lines.push(
            `${pc.dim("Added:")} ${added.map((row) => `${row.agent} · ${row.taskId}`).join(", ")}`,
        );
    }
    const removed = comparison.tasks.filter((row) => row.status === "removed");
    if (removed.length > 0) {
        lines.push(
            `${pc.dim("Removed:")} ${removed.map((row) => `${row.agent} · ${row.taskId}`).join(", ")}`,
        );
    }
    return lines.join("\n");
}
