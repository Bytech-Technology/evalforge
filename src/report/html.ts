import type { AgentSummary, RunResult, TrialResult } from "../core/types.js";
import {
    formatDuration,
    formatPercent,
    formatTokens,
    formatUsd,
    formatUtc,
} from "../utils/format.js";

export function escapeHtml(value: unknown): string {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

interface AgentRollup {
    agent: string;
    summary: AgentSummary;
    passed: number;
    trials: number;
    errors: number;
    hasCost: boolean;
    hasTokens: boolean;
    inputTokens: number;
    outputTokens: number;
    totalCostUsd: number;
    avgDurationMs: number;
    avgAgentDurationMs: number | null;
    perTask: Map<string, { passed: number; total: number }>;
    results: TrialResult[];
}

function emptySummary(agent: string): AgentSummary {
    return {
        agent,
        trials: 0,
        passed: 0,
        passRate: 0,
        avgDurationMs: 0,
        totalDurationMs: 0,
        totalCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        errors: 0,
        passAtK: [],
    };
}

function buildRollups(run: RunResult): AgentRollup[] {
    const order: string[] = [...(run.agents ?? [])];
    for (const trial of run.results) {
        if (!order.includes(trial.agent)) {
            order.push(trial.agent);
        }
    }
    const summaries = new Map((run.summary?.agents ?? []).map((item) => [item.agent, item]));

    return order.map((agent) => {
        const results = run.results.filter((trial) => trial.agent === agent);
        const summary = summaries.get(agent) ?? emptySummary(agent);
        const perTask = new Map<string, { passed: number; total: number }>();
        let passed = 0;
        let errors = 0;
        let hasCost = false;
        let hasTokens = false;
        let inputTokens = 0;
        let outputTokens = 0;
        let totalCostUsd = 0;
        let totalDurationMs = 0;
        let timedTrials = 0;
        let agentDurationTotalMs = 0;

        for (const trial of results) {
            const bucket = perTask.get(trial.taskId) ?? { passed: 0, total: 0 };
            bucket.total += 1;
            if (trial.passed) {
                bucket.passed += 1;
                passed += 1;
            }
            perTask.set(trial.taskId, bucket);
            totalDurationMs += trial.durationMs;
            if (trial.timings) {
                timedTrials += 1;
                agentDurationTotalMs += trial.timings.agentMs;
            }
            if (trial.agentOutcome?.costUsd !== undefined) {
                hasCost = true;
                totalCostUsd += trial.agentOutcome.costUsd;
            }
            if (trial.agentOutcome?.tokens !== undefined) {
                hasTokens = true;
                inputTokens += trial.agentOutcome.tokens.inputTokens;
                outputTokens += trial.agentOutcome.tokens.outputTokens;
            }
            const failedOutcome =
                trial.agentOutcome !== undefined && trial.agentOutcome.status !== "completed";
            const harnessError =
                trial.agentOutcome === undefined &&
                trial.error !== undefined &&
                trial.error.length > 0;
            if (failedOutcome || harnessError) {
                errors += 1;
            }
        }

        return {
            agent,
            summary,
            passed,
            trials: results.length,
            errors,
            hasCost,
            hasTokens,
            inputTokens,
            outputTokens,
            totalCostUsd,
            avgDurationMs: results.length > 0 ? totalDurationMs / results.length : 0,
            avgAgentDurationMs: timedTrials > 0 ? agentDurationTotalMs / timedTrials : null,
            perTask,
            results,
        };
    });
}

function rateClass(passed: number, total: number): "ok" | "bad" | "mid" {
    if (total === 0 || passed === 0) {
        return "bad";
    }
    return passed === total ? "ok" : "mid";
}

function leaderboard(run: RunResult, rollups: AgentRollup[]): string {
    const sorted = [...rollups].sort(
        (a, b) =>
            b.summary.passRate - a.summary.passRate ||
            b.passed - a.passed ||
            a.avgDurationMs - b.avgDurationMs ||
            a.agent.localeCompare(b.agent),
    );

    if (sorted.length === 0) {
        return `<p class="empty">No agents were evaluated in this run.</p>`;
    }

    const columns: Array<{ label: string; align: "left" | "right" | "center"; task?: boolean }> = [
        { label: "Agent", align: "left" },
        ...run.tasks.map((task) => ({ label: task.id, align: "center" as const, task: true })),
        { label: "Pass rate", align: "right" },
        { label: "Agent time", align: "right" },
        { label: "Total time", align: "right" },
        { label: "Tokens in / out", align: "right" },
        { label: "Est. cost", align: "right" },
    ];

    const head = columns
        .map((column, index) => {
            const cls = [
                column.align === "right" ? "num" : "",
                column.align === "center" ? "center" : "",
                column.task ? "task-col" : "",
                index === 0 ? "first" : "",
            ]
                .filter(Boolean)
                .join(" ");
            const title = column.task ? ` title="${escapeHtml(column.label)}"` : "";
            return `<th scope="col" class="${cls}"${title}>${escapeHtml(column.label)}</th>`;
        })
        .join("");

    const rows = sorted
        .map((rollup, index) => {
            const rate = rollup.summary.passRate;
            const ratePct = Math.max(0, Math.min(100, rate * 100));
            const taskCells = run.tasks
                .map((task) => {
                    const bucket = rollup.perTask.get(task.id) ?? { passed: 0, total: 0 };
                    const cls = rateClass(bucket.passed, bucket.total);
                    return `<td class="center task-col"><span class="badge ${cls}">${bucket.passed}/${bucket.total}</span></td>`;
                })
                .join("");
            const tokens = rollup.hasTokens
                ? `${formatTokens(rollup.inputTokens)} / ${formatTokens(rollup.outputTokens)}`
                : "—";
            const cost = rollup.hasCost ? formatUsd(rollup.totalCostUsd) : "—";
            return `
            <tr>
              <td class="first agent-cell"><span class="rank">${index + 1}</span><span class="agent-name">${escapeHtml(rollup.agent)}</span></td>
              ${taskCells}
              <td class="rate-cell">
                <div class="rate">
                  <span class="rate-value">${formatPercent(rate)}</span>
                  <span class="rate-frac">${rollup.passed}/${rollup.trials}</span>
                </div>
                <div class="bar" role="img" aria-label="${formatPercent(rate)} pass rate"><span class="${rateClass(rollup.passed, rollup.trials)}" style="width:${ratePct.toFixed(1)}%"></span></div>
              </td>
              <td class="num">${rollup.avgAgentDurationMs === null ? "—" : formatDuration(rollup.avgAgentDurationMs)}</td>
              <td class="num">${formatDuration(rollup.avgDurationMs)}</td>
              <td class="num">${tokens}</td>
              <td class="num">${cost}</td>
            </tr>`;
        })
        .join("");

    return `
    <div class="table-wrap">
      <table class="leaderboard">
        <thead><tr>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="table-note">Ranked by pass rate, then passed trials, then average trial time. <strong>Agent time</strong> is the time spent inside the agent adapter; <strong>total time</strong> also includes sandbox creation, setup, protected-path restore, diff and checks. Estimated cost only appears when the adapter reports token usage and the agent has pricing configured.</p>`;
}

function passAtKSection(rollups: AgentRollup[]): string {
    const maxSeries = Math.max(
        0,
        ...rollups.map((rollup) => rollup.summary.passAtK?.length ?? 0),
    );
    if (maxSeries <= 1) {
        return "";
    }
    const ks =
        maxSeries <= 5
            ? [1, 2, 3, 4, 5].slice(0, maxSeries)
            : [1, 2, 3, 5, maxSeries].filter((k, index, list) => k <= maxSeries && list.indexOf(k) === index);
    const sorted = [...rollups].sort(
        (a, b) =>
            b.summary.passRate - a.summary.passRate ||
            b.passed - a.passed ||
            a.agent.localeCompare(b.agent),
    );
    const rows = sorted
        .map((rollup) => {
            const series = rollup.summary.passAtK ?? [];
            const cells = ks
                .map((k) => {
                    const value = series[k - 1];
                    return `<td class="num">${value === undefined ? "—" : formatPercent(value)}</td>`;
                })
                .join("");
            return `<tr><td class="first agent-cell"><span class="agent-name">${escapeHtml(rollup.agent)}</span></td>${cells}</tr>`;
        })
        .join("");

    return `
  <section class="panel" aria-labelledby="passk-title">
    <p class="panel-eyebrow">Reliability</p>
    <div class="panel-head">
      <h2 class="panel-title" id="passk-title">pass@k</h2>
      <span class="panel-hint">Unbiased estimate that at least one of k independent trials solves the task, averaged over tasks.</span>
    </div>
    <div class="table-wrap">
      <table class="leaderboard">
        <thead><tr><th scope="col" class="first">Agent</th>${ks.map((k) => `<th scope="col" class="num">pass@${k}</th>`).join("")}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </section>`;
}

function checkBlock(trial: TrialResult): string {
    if (trial.checks.length === 0) {
        return `<p class="muted">No checks were executed for this trial.</p>`;
    }
    const items = trial.checks
        .map((check) => {
            const status = check.passed ? "ok" : "bad";
            const label = check.passed ? "PASS" : check.timedOut ? "TIMEOUT" : "FAIL";
            const exit =
                check.exitCode === null ? "exit —" : `exit ${escapeHtml(check.exitCode)}`;
            const output = check.output.trim()
                ? `<pre class="output">${escapeHtml(check.output)}</pre>`
                : `<p class="muted small">No output.</p>`;
            return `
          <li class="check ${status}">
            <div class="check-head">
              <span class="pill ${status}">${label}</span>
              <strong>${escapeHtml(check.name)}</strong>
              <code>${escapeHtml(check.command)}</code>
              <span class="check-meta">${exit} · ${formatDuration(check.durationMs)}</span>
            </div>
            ${output}
          </li>`;
        })
        .join("");
    return `<ul class="checks">${items}</ul>`;
}

function renderPatchLines(patch: string): string {
    const lines = patch.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
    return lines
        .map((line) => {
            let cls = "diff-ctx";
            if (
                line.startsWith("diff --git ") ||
                line.startsWith("index ") ||
                line.startsWith("--- ") ||
                line.startsWith("+++ ") ||
                line.startsWith("new file") ||
                line.startsWith("deleted file") ||
                line.startsWith("old mode") ||
                line.startsWith("new mode") ||
                line.startsWith("Binary files ")
            ) {
                cls = "diff-meta";
            } else if (line.startsWith("@@")) {
                cls = "diff-hunk";
            } else if (line.startsWith("+")) {
                cls = "diff-add";
            } else if (line.startsWith("-")) {
                cls = "diff-del";
            } else if (line.startsWith("... [diff truncated")) {
                cls = "diff-note";
            }
            return `<span class="${cls}">${escapeHtml(line)}</span>`;
        })
        .join("\n");
}

function diffBlock(trial: TrialResult): string {
    if (!trial.diff) {
        return `<p class="muted">Diff is not available for this trial.</p>`;
    }
    if (trial.diff.files.length === 0) {
        return `<p class="muted">No file changes were detected.</p>`;
    }
    const rows = trial.diff.files
        .map((file) => {
            const stats = file.binary
                ? `<span class="muted">binary</span>`
                : `<span class="add">+${file.insertions}</span> <span class="del">−${file.deletions}</span>`;
            if (!file.patch) {
                return `<li><code>${escapeHtml(file.path)}</code><span class="diff-stat">${stats}</span></li>`;
            }
            const truncated = file.patchTruncated
                ? ` <span class="diff-truncated">truncated</span>`
                : "";
            return `<li class="diff-file-item"><details class="diff-file"><summary><code>${escapeHtml(file.path)}</code><span class="diff-stat">${stats}${truncated}</span></summary><pre class="diff-patch">${renderPatchLines(file.patch)}</pre></details></li>`;
        })
        .join("");
    return `<ul class="diff-files">${rows}</ul>`;
}

function manifestSection(run: RunResult): string {
    const manifest = run.manifest;
    if (!manifest) {
        return "";
    }
    const tasks = manifest.tasks
        .map((task) => {
            const details: string[] = [
                `<p class="muted small"><strong>Source</strong> <code>${escapeHtml(task.source)}</code> · <strong>Repo</strong> <code>${escapeHtml(task.repo)}</code> · <strong>Revision</strong> ${
                    task.repoRevision
                        ? `<code>${escapeHtml(task.repoRevision)}</code>`
                        : `<span class="muted">not a git repository</span>`
                }${
                    task.goldenPatch
                        ? ` · <strong>Golden patch</strong> <code>${escapeHtml(task.goldenPatch)}</code>`
                        : ""
                }</p>`,
                `<h5>Prompt</h5>
            <pre class="output prompt">${escapeHtml(task.prompt)}</pre>`,
                `<h5>Checks</h5>
            <ul class="manifest-checks">${task.checks
                .map(
                    (check) =>
                        `<li><strong>${escapeHtml(check.name)}</strong> <code>${escapeHtml(check.command)}</code>${check.timeoutSec !== undefined ? ` <span class="muted">· ${escapeHtml(check.timeoutSec)}s</span>` : ""}</li>`,
                )
                .join("")}</ul>`,
            ];
            if (task.setup.length > 0) {
                details.push(
                    `<h5>Setup</h5><ul class="manifest-checks">${task.setup
                        .map((command) => `<li><code>${escapeHtml(command)}</code></li>`)
                        .join("")}</ul>`,
                );
            }
            if (task.protect.length > 0) {
                details.push(
                    `<p class="muted small"><strong>Protected paths</strong> ${task.protect
                        .map((item) => `<code>${escapeHtml(item)}</code>`)
                        .join(", ")}</p>`,
                );
            }
            return `<details class="manifest-task"><summary><code>${escapeHtml(task.id)}</code><span class="manifest-meta">${escapeHtml(task.name)} · ${escapeHtml(task.repo)}</span></summary><div class="manifest-body">${details.join("")}</div></details>`;
        })
        .join("");
    return `
  <section class="panel manifest" aria-labelledby="manifest-title">
    <p class="panel-eyebrow">Provenance</p>
    <div class="panel-head">
      <h2 class="panel-title" id="manifest-title">Run manifest</h2>
      <span class="panel-hint">Config hash <code>${escapeHtml(manifest.configHash.slice(0, 12))}</code></span>
    </div>
    <div class="manifest-list">${tasks || `<p class="muted">No task definitions recorded.</p>`}</div>
  </section>`;
}

function timingsBlock(trial: TrialResult): string {
    if (!trial.timings) {
        return "";
    }
    const timings = trial.timings;
    const segments: Array<{ label: string; ms: number; cls: string }> = [
        { label: "sandbox", ms: timings.sandboxMs, cls: "phase-sandbox" },
        { label: "setup", ms: timings.setupMs, cls: "phase-setup" },
        { label: "agent", ms: timings.agentMs, cls: "phase-agent" },
        { label: "protect", ms: timings.protectMs, cls: "phase-protect" },
        { label: "checks", ms: timings.checksMs, cls: "phase-checks" },
        { label: "diff", ms: timings.diffMs, cls: "phase-diff" },
    ].filter((segment) => segment.ms > 0);
    const total = segments.reduce((sum, segment) => sum + segment.ms, 0);
    if (segments.length === 0) {
        return `<p class="muted small">No timing data recorded.</p>`;
    }
    const chips = segments
        .map(
            (segment) =>
                `<span class="timing-chip ${segment.cls}"><span class="timing-dot" aria-hidden="true"></span>${escapeHtml(segment.label)} <strong>${formatDuration(segment.ms)}</strong></span>`,
        )
        .join("");
    const bars = segments
        .map(
            (segment) =>
                `<span class="timing-seg ${segment.cls}" style="width:${((segment.ms / total) * 100).toFixed(2)}%" title="${escapeHtml(segment.label)} ${formatDuration(segment.ms)}"></span>`,
        )
        .join("");
    return `<div class="timings">
            <div class="timing-chips">${chips}</div>
            <div class="timing-bar" role="img" aria-label="Trial time breakdown">${bars}</div>
          </div>`;
}

function trialBlock(trial: TrialResult): string {
    const status = trial.passed ? "ok" : "bad";
    const label = trial.passed ? "PASS" : "FAIL";
    const meta: string[] = [
        trial.timings
            ? `${formatDuration(trial.durationMs)} (agent ${formatDuration(trial.timings.agentMs)})`
            : formatDuration(trial.durationMs),
    ];
    if (trial.diff) {
        const files = trial.diff.filesChanged;
        meta.push(
            `+${trial.diff.insertions} −${trial.diff.deletions} · ${files} ${files === 1 ? "file" : "files"}`,
        );
    }
    const outcome = trial.agentOutcome;
    if (outcome?.tokens) {
        meta.push(
            `${formatTokens(outcome.tokens.inputTokens)} in / ${formatTokens(outcome.tokens.outputTokens)} out`,
        );
    }
    if (outcome?.costUsd !== undefined) {
        meta.push(formatUsd(outcome.costUsd));
    }

    const failedChecks = trial.checks.filter((check) => !check.passed).length;
    const summaryBits = [
        `<span class="pill ${status}">${label}</span>`,
        `<span class="trial-task">${escapeHtml(trial.taskName)}</span>`,
        `<span class="trial-id">${escapeHtml(trial.taskId)} · t${escapeHtml(trial.trial)}</span>`,
    ];
    if (failedChecks > 0) {
        summaryBits.push(
            `<span class="trial-flag">${failedChecks} ${failedChecks === 1 ? "check" : "checks"} failed</span>`,
        );
    }

    const errorBox = trial.error
        ? `<div class="error-box"><strong>Error</strong><span>${escapeHtml(trial.error)}</span></div>`
        : "";
    const outcomeLine = outcome
        ? `<p class="muted small">Agent status: <strong>${escapeHtml(outcome.status)}</strong>${outcome.exitCode !== undefined && outcome.exitCode !== null ? ` · exit ${escapeHtml(outcome.exitCode)}` : ""} · ${formatDuration(outcome.durationMs)}</p>`
        : "";
    const transcript = outcome?.transcript?.trim()
        ? `<pre class="output transcript">${escapeHtml(outcome.transcript)}</pre>`
        : `<p class="muted small">No transcript captured.</p>`;

    return `
        <details class="trial ${status}">
          <summary>
            <span class="trial-main">${summaryBits.join("")}</span>
            <span class="trial-meta">${escapeHtml(meta.join(" · "))}</span>
          </summary>
          <div class="trial-body">
            ${errorBox}
            ${outcomeLine}
            ${trial.timings ? `<h4>Timings</h4>${timingsBlock(trial)}` : ""}
            <h4>Checks</h4>
            ${checkBlock(trial)}
            <h4>Diff</h4>
            ${diffBlock(trial)}
            <h4>Agent transcript</h4>
            ${transcript}
          </div>
        </details>`;
}

function agentDetails(rollups: AgentRollup[]): string {
    const sorted = [...rollups].sort(
        (a, b) =>
            b.summary.passRate - a.summary.passRate ||
            b.passed - a.passed ||
            a.agent.localeCompare(b.agent),
    );
    if (sorted.length === 0) {
        return `<p class="empty">Nothing to show.</p>`;
    }
    return sorted
        .map((rollup) => {
            const ordered = [...rollup.results].sort(
                (a, b) =>
                    a.taskId.localeCompare(b.taskId) ||
                    a.trial - b.trial ||
                    a.startedAt.localeCompare(b.startedAt),
            );
            const body =
                ordered.length > 0
                    ? ordered.map((trial) => trialBlock(trial)).join("")
                    : `<p class="muted">This agent produced no trials.</p>`;
            return `
      <details class="agent-block">
        <summary>
          <span class="agent-block-title">${escapeHtml(rollup.agent)}</span>
          <span class="agent-block-meta"><span class="pill ${rateClass(rollup.passed, rollup.trials)}">${rollup.passed}/${rollup.trials} passed</span><span>${rollup.results.length} ${rollup.results.length === 1 ? "trial" : "trials"}</span></span>
        </summary>
        <div class="agent-block-body">${body}</div>
      </details>`;
        })
        .join("");
}

function safeJsonForScript(value: unknown): string {
    return JSON.stringify(value)
        .replaceAll("<", "\\u003c")
        .replaceAll("\u2028", "\\u2028")
        .replaceAll("\u2029", "\\u2029");
}

const STYLES = `
:root {
  color-scheme: dark;
  --bg: #0b0d10;
  --panel: rgba(255, 255, 255, 0.035);
  --panel-strong: rgba(255, 255, 255, 0.06);
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.16);
  --text: #ece9e4;
  --muted: #9aa1ab;
  --faint: #6f7681;
  --amber: #f6a723;
  --amber-strong: #ffbe4d;
  --pass: #3ddc97;
  --pass-bg: rgba(61, 220, 151, 0.13);
  --fail: #ff6b7a;
  --fail-bg: rgba(255, 107, 122, 0.13);
  --mid: #f6c453;
  --mid-bg: rgba(246, 196, 83, 0.13);
  --mono: ui-monospace, "Cascadia Code", "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background:
    radial-gradient(1100px 480px at 12% -8%, rgba(246, 167, 35, 0.16), transparent 62%),
    radial-gradient(900px 420px at 100% 0%, rgba(96, 165, 250, 0.08), transparent 58%),
    var(--bg);
  color: var(--text);
  font: 15px/1.55 var(--sans);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.page { max-width: 1180px; margin: 0 auto; padding: 40px 24px 64px; }
code { font-family: var(--mono); font-size: 0.86em; }
.hero { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 24px; margin-bottom: 28px; }
.brand { display: flex; align-items: center; gap: 14px; }
.brand-mark { width: 46px; height: 46px; border-radius: 13px; display: grid; place-items: center; background: linear-gradient(145deg, #ffbe4d, #e8790c); box-shadow: 0 10px 30px rgba(246, 167, 35, 0.28); flex: none; }
.brand-mark svg { width: 24px; height: 24px; display: block; }
.brand-name { font-size: 22px; font-weight: 750; letter-spacing: -0.02em; line-height: 1.1; }
.brand-sub { color: var(--muted); font-size: 13px; margin-top: 2px; }
.hero-meta { text-align: right; color: var(--muted); font-size: 13px; }
.hero-meta .run-id { color: var(--text); font-family: var(--mono); font-size: 13px; background: var(--panel-strong); border: 1px solid var(--border); border-radius: 8px; padding: 3px 9px; display: inline-block; margin-bottom: 6px; }
.hero-meta .hash { color: var(--faint); margin-top: 2px; }

.stats { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; margin-bottom: 22px; }
.stat { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 14px 16px 13px; min-width: 0; }
.stat-label { color: var(--muted); font-size: 11.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.stat-value { font-size: 24px; font-weight: 720; letter-spacing: -0.02em; margin-top: 6px; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stat-value.ok { color: var(--pass); }
.stat-value.bad { color: var(--fail); }
.stat-sub { color: var(--faint); font-size: 12px; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 20px 22px; margin-bottom: 18px; }
.panel-eyebrow { color: var(--amber); font-size: 11.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; margin: 0 0 2px; }
.panel-title { margin: 0 0 14px; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; }
.panel-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; margin-bottom: 14px; }
.panel-head .panel-title { margin: 0; }
.panel-hint { color: var(--faint); font-size: 12.5px; }

.table-wrap { overflow-x: auto; margin: 0 -4px; padding: 0 4px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--muted); font-size: 11.5px; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; padding: 6px 12px 10px; border-bottom: 1px solid var(--border-strong); white-space: nowrap; }
td { padding: 12px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
tbody tr:last-child td { border-bottom: none; }
th.num, td.num { text-align: right; white-space: nowrap; }
th.center, td.center { text-align: center; }
th.first, td.first { padding-left: 4px; }
td.rate-cell { min-width: 190px; }
.agent-cell { white-space: nowrap; }
.rank { display: inline-grid; place-items: center; width: 22px; height: 22px; margin-right: 10px; border-radius: 7px; background: var(--panel-strong); border: 1px solid var(--border); color: var(--muted); font-size: 12px; font-weight: 700; }
.agent-name { font-weight: 650; font-family: var(--mono); font-size: 13.5px; }
.rate { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
.rate-value { font-weight: 700; }
.rate-frac { color: var(--faint); font-size: 12px; }
.bar { height: 6px; border-radius: 999px; background: rgba(255, 255, 255, 0.07); overflow: hidden; }
.bar > span { display: block; height: 100%; border-radius: 999px; min-width: 3px; }
.bar > span.ok { background: linear-gradient(90deg, #2fbf82, var(--pass)); }
.bar > span.bad { background: var(--fail); }
.bar > span.mid { background: linear-gradient(90deg, #e0a11e, var(--mid)); }
.badge { display: inline-block; min-width: 44px; padding: 3px 9px; border-radius: 999px; font-size: 12.5px; font-weight: 700; border: 1px solid transparent; }
.badge.ok, .pill.ok { color: var(--pass); background: var(--pass-bg); border-color: rgba(61, 220, 151, 0.28); }
.badge.bad, .pill.bad { color: var(--fail); background: var(--fail-bg); border-color: rgba(255, 107, 122, 0.28); }
.badge.mid, .pill.mid { color: var(--mid); background: var(--mid-bg); border-color: rgba(246, 196, 83, 0.28); }
.pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 750; letter-spacing: 0.05em; border: 1px solid transparent; white-space: nowrap; }
.table-note { color: var(--faint); font-size: 12.5px; margin: 12px 0 0; }
.task-list { display: flex; flex-wrap: wrap; gap: 8px; }

.agent-block { border: 1px solid var(--border); border-radius: 12px; background: rgba(0, 0, 0, 0.14); margin-bottom: 10px; overflow: hidden; }
.agent-block:last-child { margin-bottom: 0; }
.agent-block > summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; padding: 13px 16px; cursor: pointer; list-style: none; user-select: none; }
.agent-block > summary::-webkit-details-marker { display: none; }
.agent-block > summary:hover { background: rgba(255, 255, 255, 0.025); }
.agent-block-title { font-family: var(--mono); font-weight: 700; font-size: 14px; }
.agent-block-title::before { content: "▸"; color: var(--amber); display: inline-block; width: 16px; transition: transform 0.15s ease; }
.agent-block[open] > summary .agent-block-title::before { transform: rotate(90deg); }
.agent-block-meta { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: 12.5px; }
.agent-block-body { padding: 4px 14px 14px; border-top: 1px solid var(--border); }

.trial { border: 1px solid var(--border); border-radius: 10px; margin-top: 10px; background: var(--panel); overflow: hidden; }
.trial > summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 14px; padding: 10px 14px; cursor: pointer; list-style: none; user-select: none; }
.trial > summary::-webkit-details-marker { display: none; }
.trial > summary:hover { background: rgba(255, 255, 255, 0.025); }
.trial-main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.trial-task { font-weight: 620; }
.trial-id { color: var(--faint); font-family: var(--mono); font-size: 12px; }
.trial-flag { color: var(--fail); font-size: 12.5px; }
.trial-meta { color: var(--muted); font-size: 12.5px; }
.trial-body { border-top: 1px solid var(--border); padding: 14px 16px 16px; }
.trial-body h4 { margin: 16px 0 8px; font-size: 11.5px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); font-weight: 700; }
.trial-body h4:first-child { margin-top: 0; }
.timings { display: grid; gap: 8px; }
.timing-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.timing-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border: 1px solid var(--border); border-radius: 999px; background: rgba(0, 0, 0, 0.14); font-size: 12px; color: var(--muted); white-space: nowrap; }
.timing-chip strong { color: var(--text); font-weight: 650; }
.timing-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--phase, var(--faint)); flex: none; }
.timing-bar { display: flex; height: 8px; border-radius: 999px; overflow: hidden; background: rgba(255, 255, 255, 0.06); }
.timing-seg { display: block; height: 100%; min-width: 2px; background: var(--phase, var(--faint)); }
.phase-sandbox { --phase: #8b93a1; }
.phase-setup { --phase: var(--amber); }
.phase-agent { --phase: #60a5fa; }
.phase-protect { --phase: #a78bfa; }
.phase-checks { --phase: var(--pass); }
.phase-diff { --phase: #f472b6; }
.error-box { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: baseline; background: var(--fail-bg); border: 1px solid rgba(255, 107, 122, 0.3); color: #ffd5da; border-radius: 9px; padding: 9px 12px; font-size: 13.5px; margin-bottom: 10px; overflow-wrap: anywhere; }
.error-box strong { color: var(--fail); font-size: 11.5px; letter-spacing: 0.06em; text-transform: uppercase; }
.checks { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.check { border: 1px solid var(--border); border-left: 3px solid var(--fail); border-radius: 9px; padding: 10px 12px; background: rgba(0, 0, 0, 0.16); }
.check.ok { border-left-color: var(--pass); }
.check-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
.check-head code { color: var(--muted); background: rgba(255, 255, 255, 0.05); padding: 1px 6px; border-radius: 5px; }
.check-meta { color: var(--faint); font-size: 12px; margin-left: auto; white-space: nowrap; }
.output { margin: 9px 0 0; padding: 10px 12px; background: #07090b; border: 1px solid var(--border); border-radius: 8px; color: #c9d1d9; font: 12.5px/1.55 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 340px; overflow: auto; }
.transcript { max-height: 420px; }
.diff-files { list-style: none; margin: 0; padding: 0; display: grid; gap: 5px; }
.diff-files li { padding: 6px 10px; border: 1px solid var(--border); border-radius: 7px; background: rgba(0, 0, 0, 0.14); font-size: 13px; }
.diff-files li:not(.diff-file-item) { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 14px; }
.diff-files code { overflow-wrap: anywhere; }
.diff-stat { white-space: nowrap; }
.diff-file summary { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 14px; cursor: pointer; list-style: none; }
.diff-file summary::-webkit-details-marker { display: none; }
.diff-file summary::before { content: "+"; color: var(--muted); font-family: var(--mono); font-size: 12px; margin-right: 2px; }
.diff-file[open] summary::before { content: "−"; }
.diff-file summary code { flex: 1 1 auto; }
.diff-truncated { color: var(--amber); font-size: 11.5px; }
.diff-patch { margin: 8px 0 2px; padding: 10px 12px; background: #07090b; border: 1px solid var(--border); border-radius: 8px; font: 12px/1.5 var(--mono); white-space: pre; overflow: auto; max-height: 460px; color: #c9d1d9; }
.diff-meta { color: #8b949e; }
.diff-hunk { color: #79c0ff; }
.diff-add { color: #7ee787; }
.diff-del { color: #ffa198; }
.diff-ctx { color: #c9d1d9; }
.diff-note { color: var(--amber); font-style: italic; }
.manifest-list { display: grid; gap: 6px; }
.manifest-task { border: 1px solid var(--border); border-radius: 8px; background: rgba(0, 0, 0, 0.14); padding: 7px 10px; }
.manifest-task summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; cursor: pointer; }
.manifest-meta { color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
.manifest-body { margin-top: 8px; display: grid; gap: 4px; }
.manifest-body h5 { margin: 8px 0 2px; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.manifest-body .output { margin: 0; max-height: 240px; }
.manifest-checks { margin: 0; padding-left: 18px; font-size: 13px; display: grid; gap: 3px; }
.add { color: var(--pass); }
.del { color: var(--fail); }
.muted { color: var(--muted); }
.small { font-size: 12.5px; margin: 0 0 6px; }
.empty { color: var(--muted); margin: 6px 0; }
.footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; color: var(--faint); font-size: 12.5px; margin-top: 26px; padding-top: 16px; border-top: 1px solid var(--border); }
.footer strong { color: var(--muted); font-weight: 600; }

@media (max-width: 980px) {
  .stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
  .page { padding: 26px 14px 44px; }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .hero-meta { text-align: left; }
  .panel { padding: 16px 14px; }
  .trial-meta { white-space: normal; }
}
@media print {
  body { background: #fff; color: #111; }
  .panel, .stat, .trial, .agent-block { border-color: #ccc; background: #fff; }
  details { break-inside: avoid; }
}
`;

function statCard(label: string, value: string, sub: string, tone = ""): string {
    return `<div class="stat">
        <div class="stat-label">${escapeHtml(label)}</div>
        <div class="stat-value${tone ? ` ${tone}` : ""}">${escapeHtml(value)}</div>
        <div class="stat-sub">${escapeHtml(sub)}</div>
      </div>`;
}

/**
 * Genera un reporte HTML autocontenido (sin CDN, sin JS externo, sin fuentes remotas)
 * a partir del resultado de una corrida. Todo texto dinámico se escapa.
 */
export function renderReport(run: RunResult): string {
    const rollups = buildRollups(run);
    const totalTrials = run.summary?.totalTrials ?? run.results.length;
    const passedTrials = run.summary?.passedTrials ?? run.results.filter((trial) => trial.passed).length;
    const passRate = run.summary?.passRate ?? (totalTrials > 0 ? passedTrials / totalTrials : 0);
    const totalCost = run.results.reduce(
        (sum, trial) => sum + (trial.agentOutcome?.costUsd ?? 0),
        0,
    );
    const hasAnyCost = run.results.some((trial) => trial.agentOutcome?.costUsd !== undefined);
    const inputTokens = run.results.reduce(
        (sum, trial) => sum + (trial.agentOutcome?.tokens?.inputTokens ?? 0),
        0,
    );
    const outputTokens = run.results.reduce(
        (sum, trial) => sum + (trial.agentOutcome?.tokens?.outputTokens ?? 0),
        0,
    );
    const hasAnyTokens = run.results.some((trial) => trial.agentOutcome?.tokens !== undefined);
    const errors = rollups.reduce((sum, rollup) => sum + rollup.errors, 0);
    const tone = totalTrials > 0 && passRate >= 0.999 ? "ok" : totalTrials === 0 ? "" : "bad";
    const generatedAt = new Date().toISOString();

    const stats = [
        statCard(
            "Pass rate",
            formatPercent(passRate),
            `${passedTrials} of ${totalTrials} trials passed`,
            totalTrials > 0 ? tone : "",
        ),
        statCard("Agents", String(rollups.length), rollups.map((item) => item.agent).join(", ") || "—"),
        statCard(
            "Tasks",
            String(run.tasks.length),
            `${run.trialsPerTask} ${run.trialsPerTask === 1 ? "trial" : "trials"} per task`,
        ),
        statCard("Duration", formatDuration(run.durationMs), `${run.concurrency}× concurrency`),
        statCard(
            "Est. cost",
            hasAnyCost ? formatUsd(totalCost) : "—",
            hasAnyCost ? "sum of reported usage" : "no pricing reported",
        ),
        statCard(
            "Tokens",
            hasAnyTokens ? formatTokens(inputTokens + outputTokens) : "—",
            hasAnyTokens
                ? `${formatTokens(inputTokens)} in / ${formatTokens(outputTokens)} out`
                : "no usage reported",
        ),
    ].join("");

    const tasksList = run.tasks
        .map(
            (task) =>
                `<span class="pill" style="background:var(--panel-strong);border-color:var(--border);color:var(--muted)">${escapeHtml(task.id)}${task.tags.length > 0 ? ` · ${escapeHtml(task.tags.join(", "))}` : ""}</span>`,
        )
        .join(" ");

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="EvalForge ${escapeHtml(run.evalforgeVersion)}">
<meta name="description" content="EvalForge benchmark report for run ${escapeHtml(run.id)}">
<title>EvalForge report · ${escapeHtml(run.id)}</title>
<style>${STYLES}</style>
</head>
<body>
<main class="page">
  <header class="hero">
    <div class="brand">
      <div class="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none"><path d="M12.4 2c1.3 3 .4 4.9-1.3 6.7C9.4 10.5 7.6 12.3 7.6 15a4.8 4.8 0 0 0 4.9 4.9 5.1 5.1 0 0 0 5.1-5.2c0-2-.9-3.5-2-4.9-.4 1.1-1.1 1.8-2 2.2.4-3.1-.2-6.6-1.2-10Z" fill="#2b1502"/><path d="M11.9 13.2c.9 1.2 1.7 2.1 1.7 3.4a2 2 0 0 1-4 0c0-1 .6-1.8 1.4-2.6.3.5.6.7.9.8-.1-.6 0-1.1 0-1.6Z" fill="#ffbe4d"/></svg>
      </div>
      <div>
        <div class="brand-name">EvalForge report</div>
        <div class="brand-sub">Benchmark run ${escapeHtml(run.id)} · started ${escapeHtml(formatUtc(run.startedAt))}</div>
      </div>
    </div>
    <div class="hero-meta">
      <div><span class="run-id">${escapeHtml(run.id)}</span></div>
      <div>Finished ${escapeHtml(formatUtc(run.finishedAt))} · ${escapeHtml(formatDuration(run.durationMs))}</div>
      <div class="hash">EvalForge v${escapeHtml(run.evalforgeVersion)} · schema v${escapeHtml(run.schemaVersion)}</div>
    </div>
  </header>

  <section class="stats" aria-label="Run summary">${stats}</section>

  <section class="panel" aria-labelledby="leaderboard-title">
    <p class="panel-eyebrow">Standings</p>
    <div class="panel-head">
      <h2 class="panel-title" id="leaderboard-title">Leaderboard</h2>
      <span class="panel-hint">${errors === 0 ? "No agent or harness errors" : `${errors} ${errors === 1 ? "trial had" : "trials had"} agent or harness errors`}</span>
    </div>
    ${leaderboard(run, rollups)}
  </section>

  ${passAtKSection(rollups)}

  <section class="panel" aria-labelledby="tasks-title">
    <p class="panel-eyebrow">Coverage</p>
    <div class="panel-head">
      <h2 class="panel-title" id="tasks-title">Tasks in this run</h2>
    </div>
    <div class="task-list">${tasksList || `<span class="muted">No tasks.</span>`}</div>
  </section>
  ${manifestSection(run)}

  <section class="panel" aria-labelledby="trials-title">
    <p class="panel-eyebrow">Evidence</p>
    <div class="panel-head">
      <h2 class="panel-title" id="trials-title">Trial details</h2>
      <span class="panel-hint">Expand an agent to inspect every trial, check output, diff and transcript.</span>
    </div>
    ${agentDetails(rollups)}
  </section>

  <footer class="footer">
    <span><strong>EvalForge</strong> · local benchmark harness for coding agents</span>
    <span>Generated ${escapeHtml(generatedAt)}</span>
  </footer>
</main>
<script type="application/json" id="evalforge-run">${safeJsonForScript(run)}</script>
</body>
</html>
`;
}
