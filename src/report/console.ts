import pc from "picocolors";
import { computePassAtK } from "../core/stats.js";
import type { RunResult, TrialResult } from "../core/types.js";
import {
    formatDuration,
    formatPercent,
    formatTokens,
    formatUsd,
} from "../utils/format.js";

export type Align = "left" | "right";

/** Tabla ASCII simple, sin dependencias, con columnas alineadas. */
export function renderTable(headers: string[], rows: string[][], aligns: Align[]): string {
    const widths = headers.map((header, index) =>
        Math.max(header.length, ...rows.map((row) => (row[index] ?? "").length)),
    );
    const formatLine = (cells: string[]): string =>
        cells
            .map((cell, index) => {
                const width = widths[index];
                const value = cell ?? "";
                return aligns[index] === "right" ? value.padStart(width) : value.padEnd(width);
            })
            .join("  ")
            .trimEnd();
    const divider = widths.map((width) => "-".repeat(width)).join("  ");
    return [formatLine(headers), divider, ...rows.map((row) => formatLine(row))].join("\n");
}

export function trialFailureReason(trial: TrialResult): string | null {
    if (trial.passed) {
        return null;
    }
    if (trial.error) {
        return trial.error;
    }
    const failed = trial.checks.find((check) => !check.passed);
    if (failed) {
        return `check "${failed.name}" failed${failed.timedOut ? " (timed out)" : ""}`;
    }
    return "trial failed";
}

/** Líneas coloreadas que resumen un trial para la consola. */
export function formatTrialLines(trial: TrialResult): string[] {
    const badge = trial.passed ? pc.green("PASS") : pc.red("FAIL");
    const parts = [
        badge,
        pc.bold(trial.agent),
        pc.dim("·"),
        trial.taskId,
        `t${trial.trial}`,
        pc.dim("·"),
        trial.timings
            ? `${formatDuration(trial.durationMs)} ${pc.dim(`(agent ${formatDuration(trial.timings.agentMs)})`)}`
            : formatDuration(trial.durationMs),
    ];
    if (trial.diff) {
        parts.push(
            pc.dim("·"),
            pc.green(`+${trial.diff.insertions}`),
            pc.red(`-${trial.diff.deletions}`),
        );
    }
    const lines = [parts.join(" ")];
    if (!trial.passed) {
        const reason = trialFailureReason(trial);
        if (reason) {
            lines.push(`     ${pc.red("reason:")} ${reason}`);
        }
    }
    if (trial.sandboxPath) {
        lines.push(`     ${pc.dim(`sandbox: ${trial.sandboxPath}`)}`);
    }
    return lines;
}

interface AgentRow {
    agent: string;
    passRate: number;
    passed: number;
    trials: number;
    avgDurationMs: number;
    avgAgentDurationMs: number | null;
    tokens: string;
    cost: string;
    errors: number;
    passAtK: number[];
}

export function buildConsoleLeaderboard(run: RunResult): AgentRow[] {
    const agents = [...new Set([...(run.agents ?? []), ...run.results.map((trial) => trial.agent)])];
    const rows: AgentRow[] = agents.map((agent) => {
        const summary = run.summary?.agents.find((item) => item.agent === agent);
        const trials = run.results.filter((trial) => trial.agent === agent);
        const passed = trials.filter((trial) => trial.passed).length;
        const hasTokens = trials.some((trial) => trial.agentOutcome?.tokens !== undefined);
        const hasCost = trials.some((trial) => trial.agentOutcome?.costUsd !== undefined);
        const inputTokens = trials.reduce(
            (sum, trial) => sum + (trial.agentOutcome?.tokens?.inputTokens ?? 0),
            0,
        );
        const outputTokens = trials.reduce(
            (sum, trial) => sum + (trial.agentOutcome?.tokens?.outputTokens ?? 0),
            0,
        );
        const totalCost = trials.reduce(
            (sum, trial) => sum + (trial.agentOutcome?.costUsd ?? 0),
            0,
        );
        const totalDuration = trials.reduce((sum, trial) => sum + trial.durationMs, 0);
        const timedTrials = trials.filter((trial) => trial.timings !== undefined);
        const avgAgentDurationMs =
            timedTrials.length > 0
                ? timedTrials.reduce(
                      (sum, trial) => sum + (trial.timings?.agentMs ?? 0),
                      0,
                  ) / timedTrials.length
                : null;
        const errors = trials.filter((trial) => {
            const failedOutcome =
                trial.agentOutcome !== undefined && trial.agentOutcome.status !== "completed";
            const harnessError =
                trial.agentOutcome === undefined &&
                trial.error !== undefined &&
                trial.error.length > 0;
            return failedOutcome || harnessError;
        }).length;
        return {
            agent,
            passRate: summary?.passRate ?? (trials.length > 0 ? passed / trials.length : 0),
            passed,
            trials: trials.length,
            avgDurationMs: trials.length > 0 ? totalDuration / trials.length : 0,
            avgAgentDurationMs,
            tokens: hasTokens
                ? `${formatTokens(inputTokens)} / ${formatTokens(outputTokens)}`
                : "-",
            cost: hasCost ? formatUsd(totalCost) : "-",
            errors,
            passAtK: summary?.passAtK?.length ? summary.passAtK : computePassAtK(trials),
        };
    });

    rows.sort(
        (a, b) =>
            b.passRate - a.passRate ||
            b.passed - a.passed ||
            a.avgDurationMs - b.avgDurationMs ||
            a.agent.localeCompare(b.agent),
    );
    return rows;
}

export function formatRunSummary(run: RunResult): string {
    const rows = buildConsoleLeaderboard(run).map((row) => [
        row.agent,
        formatPercent(row.passRate),
        `${row.passed}/${row.trials}`,
        row.avgAgentDurationMs === null
            ? formatDuration(row.avgDurationMs)
            : `${formatDuration(row.avgAgentDurationMs)} / ${formatDuration(row.avgDurationMs)}`,
        row.tokens,
        row.cost,
        String(row.errors),
    ]);
    const table = renderTable(
        ["Agent", "Pass rate", "Passed", "Avg agent / total", "Tokens in / out", "Cost", "Errors"],
        rows,
        ["left", "right", "right", "right", "right", "right", "right"],
    );
    const total = run.summary?.totalTrials ?? run.results.length;
    const passed = run.summary?.passedTrials ?? run.results.filter((trial) => trial.passed).length;
    const header = `${passed}/${total} trials passed (${formatPercent(total > 0 ? passed / total : 0)}) in ${formatDuration(run.durationMs)}`;
    const withPassAtK = buildConsoleLeaderboard(run).filter((row) => row.passAtK.length > 1);
    const lines = [`${pc.bold("Summary")} ${pc.dim("·")} ${header}`, table];
    if (withPassAtK.length > 0) {
        lines.push("");
        lines.push(pc.bold("pass@k"));
        for (const row of withPassAtK) {
            const series = row.passAtK
                .map((value, index) => `pass@${index + 1} ${formatPercent(value)}`)
                .join(" · ");
            lines.push(`  ${row.agent.padEnd(22)} ${series}`);
        }
    }
    return lines.join("\n");
}
