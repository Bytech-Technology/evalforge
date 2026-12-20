import pc from "picocolors";
import type { RunComparison, TaskCompareRow } from "../core/compare.js";
import {
    formatCostCoverage,
    formatCostValue,
    formatDuration,
    formatPercent,
    formatUsd,
} from "../utils/format.js";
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

function shortFingerprint(value: string | null): string {
    return value ? value.slice(0, 12) : "—";
}

function taskLine(row: TaskCompareRow): string {
    return `  ${pc.bold(row.agent)} · ${row.taskId}: ${formatPercent(row.baseRate)} (${row.basePassed}/${row.baseTrials}) → ${formatPercent(row.candidateRate)} (${row.candidatePassed}/${row.candidateTrials})`;
}

function suiteWarningLines(comparison: RunComparison): string[] {
    const lines: string[] = [];
    if (comparison.suiteCompatibility === "mismatch") {
        lines.push(
            `${pc.bold(pc.yellow("Benchmark changed:"))} suite fingerprints differ, so overall deltas are not directly comparable.`,
        );
        lines.push(pc.dim(`  base suite      ${shortFingerprint(comparison.baseSuiteFingerprint)}`));
        lines.push(
            pc.dim(`  candidate suite ${shortFingerprint(comparison.candidateSuiteFingerprint)}`),
        );
        lines.push(
            pc.dim(
                "  Per-task results only cover common, unmodified tasks; gates are blocked unless --allow-incompatible-suites is passed.",
            ),
        );
    } else if (comparison.suiteCompatibility === "unknown") {
        lines.push(
            `${pc.bold(pc.yellow("Suite compatibility unverified:"))} one or both runs have no suite fingerprint (saved before v0.3).`,
        );
        if (comparison.benchmarkChanged) {
            lines.push(
                pc.dim(
                    "  Task definitions changed between the runs; per-task results only cover common, unmodified tasks.",
                ),
            );
        }
    }
    return lines;
}

function taskChangeLines(comparison: RunComparison): string[] {
    if (comparison.taskChanges.length === 0) {
        return [];
    }
    const added = comparison.taskChanges.filter((change) => change.status === "added");
    const removed = comparison.taskChanges.filter((change) => change.status === "removed");
    const modified = comparison.taskChanges.filter((change) => change.status === "modified");
    const lines = [pc.bold("Task changes")];
    if (added.length > 0) {
        lines.push(`  Added tasks: ${added.map((change) => change.taskId).join(", ")}`);
    }
    if (removed.length > 0) {
        lines.push(`  Removed tasks: ${removed.map((change) => change.taskId).join(", ")}`);
    }
    if (modified.length > 0) {
        lines.push(
            `  Modified tasks: ${modified
                .map(
                    (change) =>
                        `${change.taskId} (${(change.changedFields ?? []).join(", ") || "definition"})`,
                )
                .join("; ")}`,
        );
    }
    return lines;
}

/** Render en texto para `evalforge compare`. */
export function formatComparison(comparison: RunComparison): string {
    const { base, candidate } = comparison;
    const lines: string[] = [];
    lines.push(
        `${pc.bold("Compare")} ${comparison.baseId} ${pc.dim("→")} ${comparison.candidateId}`,
    );
    lines.push(...suiteWarningLines(comparison));
    lines.push(...taskChangeLines(comparison));

    const overallLabel = comparison.benchmarkChanged ? "Overall (not comparable)" : "Overall";
    const costDelta =
        comparison.deltaCostUsd === null ? "—" : signedUsd(comparison.deltaCostUsd);
    lines.push(
        `${overallLabel}  ${formatPercent(base.passRate)} (${base.passedTrials}/${base.totalTrials}) ${pc.dim("→")} ${formatPercent(candidate.passRate)} (${candidate.passedTrials}/${candidate.totalTrials})  ${signedPoints(comparison.deltaPassRate)}  ${pc.dim("·")}  duration ${formatDuration(base.durationMs)} → ${formatDuration(candidate.durationMs)} (${signedDuration(comparison.deltaDurationMs)})  ${pc.dim("·")}  cost ${formatCostValue(base)} → ${formatCostValue(candidate)} (${costDelta})`,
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
        row.base.totalCostUsd === null || row.candidate.totalCostUsd === null
            ? "—"
            : signedUsd(row.candidate.totalCostUsd - row.base.totalCostUsd),
        `${formatCostCoverage(row.base)} → ${formatCostCoverage(row.candidate)}`,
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
                "Cost coverage",
            ],
            rows,
            ["left", "right", "right", "right", "right", "right", "right", "right"],
        ),
    );

    lines.push("");
    if (comparison.regressions.length > 0) {
        lines.push(
            pc.bold(
                pc.red(comparison.benchmarkChanged ? "Regressions (comparable tasks)" : "Regressions"),
            ),
        );
        for (const row of comparison.regressions) {
            lines.push(taskLine(row));
        }
    } else {
        lines.push(pc.dim("No regressions detected."));
    }
    if (comparison.improvements.length > 0) {
        lines.push(
            pc.bold(
                pc.green(
                    comparison.benchmarkChanged ? "Improvements (comparable tasks)" : "Improvements",
                ),
            ),
        );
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
