import { summarizeCost, trialCost } from "../core/cost.js";
import { summarizeResults } from "../core/stats.js";
import {
    isDeferredTrial,
    type AgentSummary,
    type CostSummary,
    type RunResult,
    type TrialResult,
} from "../core/types.js";
import {
    formatCostCoverage,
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
    cost: CostSummary;
    hasTokens: boolean;
    inputTokens: number;
    outputTokens: number;
    avgDurationMs: number;
    avgAgentDurationMs: number | null;
    perTask: Map<string, { passed: number; total: number }>;
    results: TrialResult[];
}

function emptySummary(agent: string): AgentSummary {
    return {
        ...summarizeCost([]),
        agent,
        trials: 0,
        passed: 0,
        passRate: 0,
        avgDurationMs: 0,
        totalDurationMs: 0,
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
        // Deferred attempts (quota/rate limit) are history only and never scored.
        const results = run.results.filter(
            (trial) => trial.agent === agent && !isDeferredTrial(trial),
        );
        const summary = summaries.get(agent) ?? emptySummary(agent);
        const perTask = new Map<string, { passed: number; total: number }>();
        let passed = 0;
        let errors = 0;
        let hasTokens = false;
        let inputTokens = 0;
        let outputTokens = 0;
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
            cost: summarizeCost(results),
            hasTokens,
            inputTokens,
            outputTokens,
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
        { label: "Cost", align: "right" },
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
            const coverage = formatCostCoverage(rollup.cost);
            const cost = rollup.cost.costAvailable && rollup.cost.totalCostUsd !== null
                ? `${formatUsd(rollup.cost.totalCostUsd)} <span class="muted">(${coverage})</span>`
                : `— <span class="muted">(${coverage})</span>`;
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
    <p class="table-note">Ranked by pass rate, then passed trials, then average trial time. <strong>Agent time</strong> is the time spent inside the agent adapter; <strong>total time</strong> also includes sandbox creation, setup, protected-path restore, diff and checks. Cost shows the sum of costs reported or estimated from configured pricing, with <strong>coverage</strong> as trials with cost / total trials: <code>—</code> means unknown, <code>$0.00</code> is a reported zero, and a partial ratio means the total covers only the trials that have cost.</p>`;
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

function fingerprintChip(label: string, value: string | undefined): string {
    if (!value) {
        return "";
    }
    return `<span>${escapeHtml(label)} <code title="${escapeHtml(value)}">${escapeHtml(value.slice(0, 12))}</code></span>`;
}

function manifestSection(run: RunResult): string {
    const manifest = run.manifest;
    if (!manifest) {
        return "";
    }

    const repos = manifest.repos?.length
        ? `<div class="manifest-provenance-block">
            <h5>Repositories</h5>
            <ul class="manifest-checks">${manifest.repos
                .map(
                    (repo) =>
                        `<li><code>${escapeHtml(repo.repo)}</code> · ${
                            repo.repoRevision
                                ? `<span class="muted">revision</span> <code>${escapeHtml(repo.repoRevision.slice(0, 12))}</code>`
                                : `<span class="muted">not a git repository</span>`
                        } · <span class="muted">${repo.dirty === null ? "dirty: n/a" : repo.dirty ? "dirty" : "clean"}</span> · <span class="muted">content</span> <code title="${escapeHtml(repo.contentHash)}">${escapeHtml(repo.contentHash.slice(0, 12))}</code></li>`,
                )
                .join("")}</ul>
        </div>`
        : "";

    const environment = manifest.environment
        ? `<div class="manifest-provenance-block">
            <h5>Environment</h5>
            <ul class="manifest-checks">
                <li><strong>OS</strong> <code>${escapeHtml(manifest.environment.platform)} ${escapeHtml(manifest.environment.arch)}</code> <span class="muted">${escapeHtml(manifest.environment.release)}</span></li>
                <li><strong>Node</strong> <code>${escapeHtml(manifest.environment.node)}</code> · <strong>Git</strong> ${
                    manifest.environment.git
                        ? `<code>${escapeHtml(manifest.environment.git)}</code>`
                        : `<span class="muted">not available</span>`
                }</li>
                <li><strong>EvalForge</strong> <code>${escapeHtml(manifest.environment.evalforge)}</code></li>
                ${
                    manifest.environment.lockfiles.length > 0
                        ? manifest.environment.lockfiles
                              .map(
                                  (lockfile) =>
                                      `<li><strong>Lockfile</strong> <code>${escapeHtml(lockfile.path)}</code> <code title="${escapeHtml(lockfile.sha256)}">${escapeHtml(lockfile.sha256.slice(0, 12))}</code></li>`,
                              )
                              .join("")
                        : `<li><span class="muted">No lockfiles detected.</span></li>`
                }
            </ul>
        </div>`
        : "";

    const agents = manifest.agents
        ? `<div class="manifest-provenance-block">
            <h5>Agents</h5>
            <ul class="manifest-checks">${Object.entries(manifest.agents)
                .map(([name, info]) => {
                    const descriptor = [info.provider, info.model ?? info.command]
                        .filter((part): part is string => Boolean(part))
                        .join(" · ");
                    const reported =
                        info.reportedModels && info.reportedModels.length > 0
                            ? ` · reported model ${info.reportedModels
                                  .map((model) => `<code>${escapeHtml(model)}</code>`)
                                  .join(", ")}`
                            : "";
                    const modelFingerprints =
                        info.modelFingerprints && info.modelFingerprints.length > 0
                            ? ` · model fingerprint ${info.modelFingerprints
                                  .map((value) => `<code>${escapeHtml(value)}</code>`)
                                  .join(", ")}`
                            : "";
                    const fingerprint = manifest.agentFingerprints?.[name];
                    return `<li><strong>${escapeHtml(name)}</strong> <span class="muted">${escapeHtml(descriptor)}</span>${
                        fingerprint
                            ? ` · <span class="muted">agent</span> <code title="${escapeHtml(fingerprint)}">${escapeHtml(fingerprint.slice(0, 12))}</code>`
                            : ""
                    }${reported}${modelFingerprints}</li>`;
                })
                .join("")}</ul>
        </div>`
        : "";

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
                }${
                    task.goldenPatchHash
                        ? ` · <strong>Patch hash</strong> <code title="${escapeHtml(task.goldenPatchHash)}">${escapeHtml(task.goldenPatchHash.slice(0, 12))}</code>`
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

    const provenance = [repos, environment, agents].filter(Boolean).join("");

    return `
  <section class="panel manifest" aria-labelledby="manifest-title">
    <p class="panel-eyebrow">Provenance</p>
    <div class="panel-head">
      <h2 class="panel-title" id="manifest-title">Run manifest</h2>
      <div class="manifest-hashes">
        ${fingerprintChip("Config", manifest.configHash)}
        ${fingerprintChip("Suite", manifest.suiteFingerprint)}
        ${fingerprintChip("Environment", manifest.environmentFingerprint)}
      </div>
    </div>
    ${provenance ? `<div class="manifest-provenance">${provenance}</div>` : ""}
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

function timingOverview(run: RunResult): string {
    const timed = run.results.filter((trial) => trial.timings !== undefined);
    if (timed.length === 0) {
        return "";
    }
    const phases: Array<{ label: string; key: keyof NonNullable<TrialResult["timings"]>; cls: string }> = [
        { label: "sandbox", key: "sandboxMs", cls: "phase-sandbox" },
        { label: "setup", key: "setupMs", cls: "phase-setup" },
        { label: "agent", key: "agentMs", cls: "phase-agent" },
        { label: "protect", key: "protectMs", cls: "phase-protect" },
        { label: "checks", key: "checksMs", cls: "phase-checks" },
        { label: "diff", key: "diffMs", cls: "phase-diff" },
    ];
    const totals = phases.map((phase) => ({
        ...phase,
        ms: timed.reduce((sum, trial) => sum + (trial.timings?.[phase.key] ?? 0), 0),
    }));
    const total = totals.reduce((sum, phase) => sum + phase.ms, 0);
    if (total <= 0) {
        return "";
    }
    const segments = totals
        .filter((phase) => phase.ms > 0)
        .map(
            (phase) =>
                `<span class="timing-seg ${phase.cls}" style="width:${((phase.ms / total) * 100).toFixed(2)}%" title="${escapeHtml(phase.label)} ${formatDuration(phase.ms)}"></span>`,
        )
        .join("");
    const legend = totals
        .filter((phase) => phase.ms > 0)
        .map(
            (phase) =>
                `<span><i class="${phase.cls}" aria-hidden="true"></i>${escapeHtml(phase.label)} <strong>${formatDuration(phase.ms)}</strong> <span class="muted">${formatPercent(phase.ms / total)}</span></span>`,
        )
        .join("");
    return `
  <section class="panel" aria-labelledby="timing-title">
    <p class="panel-eyebrow">Performance</p>
    <div class="panel-head">
      <h2 class="panel-title" id="timing-title">Where the time went</h2>
      <span class="panel-hint">${timed.length} timed ${timed.length === 1 ? "trial" : "trials"} · phase totals exclude cleanup and process overhead</span>
    </div>
    <div class="timing-bar timing-bar-lg" role="img" aria-label="Aggregate time by phase">${segments}</div>
    <div class="timing-legend">${legend}</div>
  </section>`;
}

/** Status for rendering/filtering; legacy runs saved before `status` existed fall back to `passed`. */
function effectiveStatus(trial: TrialResult): "passed" | "failed" | "deferred" {
    if (isDeferredTrial(trial)) {
        return "deferred";
    }
    return trial.passed ? "passed" : "failed";
}

function trialSearchText(trial: TrialResult): string {
    const bits: string[] = [
        trial.agent,
        trial.taskId,
        trial.taskName,
        effectiveStatus(trial),
        trial.error ?? "",
    ];
    for (const check of trial.checks) {
        bits.push(check.name, check.command, check.output.slice(0, 600));
    }
    for (const file of trial.diff?.files ?? []) {
        bits.push(file.path);
    }
    if (trial.agentOutcome?.transcript) {
        bits.push(trial.agentOutcome.transcript.slice(0, 2000));
    }
    return bits.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
}

function trialBlock(trial: TrialResult): string {
    const deferred = isDeferredTrial(trial);
    const status = deferred ? "mid" : trial.passed ? "ok" : "bad";
    const label = deferred ? "DEFERRED" : trial.passed ? "PASS" : "FAIL";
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
    const trialCostValue = trialCost(trial);
    if (trialCostValue) {
        meta.push(
            `${formatUsd(trialCostValue.amount)}${trialCostValue.source === "estimated" ? " est." : ""}`,
        );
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
        <details class="trial ${status}" data-trial data-agent="${escapeHtml(trial.agent)}" data-task="${escapeHtml(trial.taskId)}" data-status="${effectiveStatus(trial)}" data-text="${escapeHtml(trialSearchText(trial))}">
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

function filterToolbar(run: RunResult, rollups: AgentRollup[]): string {
    const agents = [...new Set(rollups.map((rollup) => rollup.agent))].sort((a, b) =>
        a.localeCompare(b),
    );
    const tasks = [...run.tasks].sort((a, b) => a.id.localeCompare(b.id));
    const agentOptions = [
        `<option value="all">All agents</option>`,
        ...agents.map((agent) => `<option value="${escapeHtml(agent)}">${escapeHtml(agent)}</option>`),
    ].join("");
    const taskOptions = [
        `<option value="all">All tasks</option>`,
        ...tasks.map((task) => `<option value="${escapeHtml(task.id)}">${escapeHtml(task.id)}</option>`),
    ].join("");
    return `
    <div class="toolbar" role="search" aria-label="Filter trials">
      <label class="sr-only" for="trial-search">Search trials</label>
      <input id="trial-search" class="toolbar-search" type="search" placeholder="Search trials, files, checks, transcripts…" autocomplete="off" spellcheck="false">
      <label class="sr-only" for="status-filter">Status</label>
      <select id="status-filter" aria-label="Filter by status">
        <option value="all">All statuses</option>
        <option value="passed">Passed</option>
        <option value="failed">Failed</option>
        <option value="deferred">Deferred</option>
      </select>
      <label class="sr-only" for="agent-filter">Agent</label>
      <select id="agent-filter" aria-label="Filter by agent">${agentOptions}</select>
      <label class="sr-only" for="task-filter">Task</label>
      <select id="task-filter" aria-label="Filter by task">${taskOptions}</select>
      <button type="button" id="expand-all" class="toolbar-btn">Expand all</button>
      <button type="button" id="collapse-all" class="toolbar-btn">Collapse all</button>
      <span class="toolbar-count" id="trial-count" aria-live="polite">${run.results.length} ${run.results.length === 1 ? "trial" : "trials"}</span>
    </div>
    <p class="empty" id="trial-empty" hidden>No trials match the current filters.</p>`;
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
      <details class="agent-block" data-agent-block data-agent="${escapeHtml(rollup.agent)}">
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

// Small self-contained enhancement layer for the report: theme toggle, trial filters,
// expand/collapse and the "/" shortcut. The report remains fully readable without it.
const CLIENT_SCRIPT = `(function () {
  "use strict";
  var root = document.documentElement;
  var STORAGE_KEY = "evalforge-theme";
  var toggle = document.getElementById("theme-toggle");
  var label = document.getElementById("theme-label");
  var icon = document.getElementById("theme-icon");
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function readTheme() {
    try { return window.localStorage.getItem(STORAGE_KEY); } catch (error) { return null; }
  }
  function saveTheme(value) {
    try { window.localStorage.setItem(STORAGE_KEY, value); } catch (error) { /* file:// or private mode */ }
  }
  function effectiveTheme() {
    if (root.getAttribute("data-theme")) return root.getAttribute("data-theme");
    return media && !media.matches ? "light" : "dark";
  }
  function paintToggle() {
    var theme = effectiveTheme();
    if (label) label.textContent = theme === "light" ? "Light" : "Dark";
    if (icon) icon.textContent = theme === "light" ? "\\u2600" : "\\u263E";
    if (toggle) toggle.setAttribute("aria-label", "Switch to " + (theme === "light" ? "dark" : "light") + " theme");
  }
  var stored = readTheme();
  if (stored === "light" || stored === "dark") root.setAttribute("data-theme", stored);
  paintToggle();
  if (toggle) {
    toggle.addEventListener("click", function () {
      var next = effectiveTheme() === "light" ? "dark" : "light";
      root.setAttribute("data-theme", next);
      saveTheme(next);
      paintToggle();
    });
  }
  if (media && media.addEventListener) media.addEventListener("change", paintToggle);

  var trials = Array.prototype.slice.call(document.querySelectorAll("[data-trial]"));
  var blocks = Array.prototype.slice.call(document.querySelectorAll("[data-agent-block]"));
  var search = document.getElementById("trial-search");
  var status = document.getElementById("status-filter");
  var agent = document.getElementById("agent-filter");
  var task = document.getElementById("task-filter");
  var count = document.getElementById("trial-count");
  var empty = document.getElementById("trial-empty");
  var total = trials.length;
  if (!total) return;

  function applyFilters() {
    var query = (search && search.value ? search.value : "").trim().toLowerCase();
    var terms = query.split(/\\s+/).filter(Boolean);
    var statusValue = status ? status.value : "all";
    var agentValue = agent ? agent.value : "all";
    var taskValue = task ? task.value : "all";
    var filtering = terms.length > 0 || statusValue !== "all" || agentValue !== "all" || taskValue !== "all";
    var visible = 0;
    trials.forEach(function (trial) {
      var text = trial.getAttribute("data-text") || "";
      var match = (statusValue === "all" || trial.getAttribute("data-status") === statusValue)
        && (agentValue === "all" || trial.getAttribute("data-agent") === agentValue)
        && (taskValue === "all" || trial.getAttribute("data-task") === taskValue)
        && terms.every(function (term) { return text.indexOf(term) !== -1; });
      trial.hidden = !match;
      if (match) visible += 1;
    });
    blocks.forEach(function (block) {
      var hasVisible = Array.prototype.slice.call(block.querySelectorAll("[data-trial]")).some(function (trial) {
        return !trial.hidden;
      });
      block.hidden = !hasVisible;
      if (hasVisible && filtering) block.open = true;
    });
    if (count) {
      count.textContent = filtering
        ? visible + " of " + total + (total === 1 ? " trial" : " trials")
        : total + (total === 1 ? " trial" : " trials");
    }
    if (empty) {
      empty.hidden = !(filtering && visible === 0);
      empty.textContent = "No trials match the current filters.";
    }
  }
  [search, status, agent, task].forEach(function (element) {
    if (!element) return;
    element.addEventListener("input", applyFilters);
    element.addEventListener("change", applyFilters);
  });

  function setTrials(open) {
    trials.forEach(function (trial) { if (open ? !trial.hidden : true) trial.open = open; });
    blocks.forEach(function (block) { if (open ? !block.hidden : true) block.open = open; });
  }
  var expand = document.getElementById("expand-all");
  var collapse = document.getElementById("collapse-all");
  if (expand) expand.addEventListener("click", function () { setTrials(true); });
  if (collapse) collapse.addEventListener("click", function () { setTrials(false); });

  document.addEventListener("keydown", function (event) {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    var target = event.target;
    var tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select" || (target && target.isContentEditable)) return;
    if (!search) return;
    event.preventDefault();
    search.focus();
    search.select();
  });
})();`;

const LIGHT_THEME_VARS = `
  color-scheme: light;
  --bg: #f4f2ee;
  --panel: #ffffff;
  --panel-strong: #efebe4;
  --border: rgba(24, 30, 38, 0.12);
  --border-strong: rgba(24, 30, 38, 0.24);
  --text: #1b1f24;
  --muted: #5d6672;
  --faint: #7a8390;
  --amber: #b45309;
  --amber-strong: #d97706;
  --pass: #0f8a5f;
  --pass-bg: rgba(16, 185, 129, 0.12);
  --fail: #c0344a;
  --fail-bg: rgba(225, 29, 72, 0.1);
  --mid: #a16207;
  --mid-bg: rgba(202, 138, 4, 0.14);
  --glow-amber: rgba(217, 119, 6, 0.13);
  --glow-blue: rgba(37, 99, 235, 0.06);
  --inset: rgba(24, 30, 38, 0.045);
  --hover: rgba(24, 30, 38, 0.045);
  --track: rgba(24, 30, 38, 0.09);
  --code-bg: #f6f8fa;
  --code-text: #24292f;
  --error-text: #8a1c2b;
  --diff-meta: #6e7781;
  --diff-hunk: #0550ae;
  --diff-add: #0a7a3f;
  --diff-del: #b91c1c;
  --diff-ctx: #24292f;
  --sticky: rgba(244, 242, 238, 0.92);
  --shadow: rgba(24, 30, 38, 0.14);
`;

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
  --glow-amber: rgba(246, 167, 35, 0.16);
  --glow-blue: rgba(96, 165, 250, 0.08);
  --inset: rgba(0, 0, 0, 0.14);
  --hover: rgba(255, 255, 255, 0.025);
  --track: rgba(255, 255, 255, 0.07);
  --code-bg: #07090b;
  --code-text: #c9d1d9;
  --error-text: #ffd5da;
  --diff-meta: #8b949e;
  --diff-hunk: #79c0ff;
  --diff-add: #7ee787;
  --diff-del: #ffa198;
  --diff-ctx: #c9d1d9;
  --sticky: rgba(11, 13, 16, 0.88);
  --shadow: rgba(0, 0, 0, 0.35);
  --mono: ui-monospace, "Cascadia Code", "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
:root[data-theme="light"] {${LIGHT_THEME_VARS}}
@media (prefers-color-scheme: light) {
  :root:not([data-theme]) {${LIGHT_THEME_VARS}}
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background:
    radial-gradient(1100px 480px at 12% -8%, var(--glow-amber), transparent 62%),
    radial-gradient(900px 420px at 100% 0%, var(--glow-blue), transparent 58%),
    var(--bg);
  color: var(--text);
  font: 15px/1.55 var(--sans);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
:focus-visible { outline: 2px solid var(--amber); outline-offset: 2px; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.page { max-width: 1180px; margin: 0 auto; padding: 40px 24px 64px; }
code { font-family: var(--mono); font-size: 0.86em; }
.hero { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 24px; margin-bottom: 28px; }
.brand { display: flex; align-items: center; gap: 14px; }
.brand-mark { width: 46px; height: 46px; border-radius: 13px; display: grid; place-items: center; background: linear-gradient(145deg, #ffbe4d, #e8790c); box-shadow: 0 10px 30px rgba(246, 167, 35, 0.28); flex: none; }
.brand-mark svg { width: 24px; height: 24px; display: block; }
.brand-name { font-size: 22px; font-weight: 750; letter-spacing: -0.02em; line-height: 1.1; }
.brand-sub { color: var(--muted); font-size: 13px; margin-top: 2px; }
.hero-side { display: flex; flex-direction: column; align-items: flex-end; gap: 10px; }
.hero-meta { text-align: right; color: var(--muted); font-size: 13px; }
.hero-meta .run-id { color: var(--text); font-family: var(--mono); font-size: 13px; background: var(--panel-strong); border: 1px solid var(--border); border-radius: 8px; padding: 3px 9px; display: inline-block; margin-bottom: 6px; }
.hero-meta .hash { color: var(--faint); margin-top: 2px; }
.theme-toggle { display: inline-flex; align-items: center; gap: 6px; padding: 6px 11px; border: 1px solid var(--border); border-radius: 999px; background: var(--panel); color: var(--muted); font: inherit; font-size: 12.5px; cursor: pointer; transition: color 0.15s ease, border-color 0.15s ease; }
.theme-toggle:hover { border-color: var(--border-strong); color: var(--text); }
.theme-icon { font-size: 14px; line-height: 1; }

.stats { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; margin-bottom: 22px; }
.stat { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 14px 16px 13px; min-width: 0; }
.stat-label { color: var(--muted); font-size: 11.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.stat-value { font-size: 24px; font-weight: 720; letter-spacing: -0.02em; margin-top: 6px; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stat-value.ok { color: var(--pass); }
.stat-value.bad { color: var(--fail); }
.stat-sub { color: var(--faint); font-size: 12px; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 20px 22px; margin-bottom: 18px; box-shadow: 0 14px 40px -32px var(--shadow); }
.panel-eyebrow { color: var(--amber); font-size: 11.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; margin: 0 0 2px; }
.panel-title { margin: 0 0 14px; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; }
.panel-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; margin-bottom: 14px; }
.panel-head .panel-title { margin: 0; }
.panel-hint { color: var(--faint); font-size: 12.5px; }

.toolbar { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; margin-bottom: 12px; border: 1px solid var(--border); border-radius: 12px; background: var(--sticky); backdrop-filter: blur(10px); transition: border-color 0.15s ease; }
.toolbar:focus-within { border-color: var(--border-strong); }
[hidden] { display: none !important; }
.toolbar-search { flex: 1 1 260px; min-width: 180px; }
.toolbar input[type="search"], .toolbar select, .toolbar-btn { font: inherit; font-size: 13px; color: var(--text); background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 7px 9px; }
.toolbar input[type="search"] { padding: 7px 10px; }
.toolbar input[type="search"]::placeholder { color: var(--faint); }
.toolbar select { cursor: pointer; }
.toolbar-btn { cursor: pointer; color: var(--muted); transition: color 0.15s ease, border-color 0.15s ease; }
.toolbar-btn:hover { color: var(--text); border-color: var(--border-strong); }
.toolbar-count { color: var(--muted); font-size: 12.5px; margin-left: auto; white-space: nowrap; }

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
.bar { height: 6px; border-radius: 999px; background: var(--track); overflow: hidden; }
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

.agent-block { border: 1px solid var(--border); border-radius: 12px; background: var(--inset); margin-bottom: 10px; overflow: hidden; }
.agent-block:last-child { margin-bottom: 0; }
.agent-block > summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; padding: 13px 16px; cursor: pointer; list-style: none; user-select: none; }
.agent-block > summary::-webkit-details-marker { display: none; }
.agent-block > summary:hover { background: var(--hover); }
.agent-block-title { font-family: var(--mono); font-weight: 700; font-size: 14px; }
.agent-block-title::before { content: "▸"; color: var(--amber); display: inline-block; width: 16px; transition: transform 0.15s ease; }
.agent-block[open] > summary .agent-block-title::before { transform: rotate(90deg); }
.agent-block-meta { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: 12.5px; }
.agent-block-body { padding: 4px 14px 14px; border-top: 1px solid var(--border); }

.trial { border: 1px solid var(--border); border-radius: 10px; margin-top: 10px; background: var(--panel); overflow: hidden; }
.deferred-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.deferred-item { border: 1px solid var(--border); border-left: 3px solid var(--mid); border-radius: 10px; padding: 10px 14px; background: var(--panel); }
.trial > summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 14px; padding: 10px 14px; cursor: pointer; list-style: none; user-select: none; }
.trial > summary::-webkit-details-marker { display: none; }
.trial > summary:hover { background: var(--hover); }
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
.timing-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border: 1px solid var(--border); border-radius: 999px; background: var(--inset); font-size: 12px; color: var(--muted); white-space: nowrap; }
.timing-chip strong { color: var(--text); font-weight: 650; }
.timing-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--phase, var(--faint)); flex: none; }
.timing-bar { display: flex; height: 8px; border-radius: 999px; overflow: hidden; background: var(--track); }
.timing-bar-lg { height: 12px; margin: 10px 0 12px; }
.timing-seg { display: block; height: 100%; min-width: 2px; background: var(--phase, var(--faint)); }
.timing-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; color: var(--muted); font-size: 12.5px; }
.timing-legend > span { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.timing-legend i { width: 8px; height: 8px; border-radius: 50%; background: var(--phase, var(--faint)); display: inline-block; flex: none; }
.timing-legend strong { color: var(--text); font-weight: 650; }
.phase-sandbox { --phase: #8b93a1; }
.phase-setup { --phase: var(--amber); }
.phase-agent { --phase: #60a5fa; }
.phase-protect { --phase: #a78bfa; }
.phase-checks { --phase: var(--pass); }
.phase-diff { --phase: #f472b6; }
.error-box { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: baseline; background: var(--fail-bg); border: 1px solid rgba(255, 107, 122, 0.3); color: var(--error-text); border-radius: 9px; padding: 9px 12px; font-size: 13.5px; margin-bottom: 10px; overflow-wrap: anywhere; }
.error-box strong { color: var(--fail); font-size: 11.5px; letter-spacing: 0.06em; text-transform: uppercase; }
.checks { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.check { border: 1px solid var(--border); border-left: 3px solid var(--fail); border-radius: 9px; padding: 10px 12px; background: var(--inset); }
.check.ok { border-left-color: var(--pass); }
.check-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
.check-head code { color: var(--muted); background: var(--inset); padding: 1px 6px; border-radius: 5px; }
.check-meta { color: var(--faint); font-size: 12px; margin-left: auto; white-space: nowrap; }
.output { margin: 9px 0 0; padding: 10px 12px; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; color: var(--code-text); font: 12.5px/1.55 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 340px; overflow: auto; }
.transcript { max-height: 420px; }
.diff-files { list-style: none; margin: 0; padding: 0; display: grid; gap: 5px; }
.diff-files li { padding: 6px 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--inset); font-size: 13px; }
.diff-files li:not(.diff-file-item) { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 14px; }
.diff-files code { overflow-wrap: anywhere; }
.diff-stat { white-space: nowrap; }
.diff-file summary { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 14px; cursor: pointer; list-style: none; }
.diff-file summary::-webkit-details-marker { display: none; }
.diff-file summary::before { content: "+"; color: var(--muted); font-family: var(--mono); font-size: 12px; margin-right: 2px; }
.diff-file[open] summary::before { content: "−"; }
.diff-file summary code { flex: 1 1 auto; }
.diff-truncated { color: var(--amber); font-size: 11.5px; }
.diff-patch { margin: 8px 0 2px; padding: 10px 12px; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; font: 12px/1.5 var(--mono); white-space: pre; overflow: auto; max-height: 460px; color: var(--code-text); }
.diff-meta { color: var(--diff-meta); }
.diff-hunk { color: var(--diff-hunk); }
.diff-add { color: var(--diff-add); }
.diff-del { color: var(--diff-del); }
.diff-ctx { color: var(--diff-ctx); }
.diff-note { color: var(--amber); font-style: italic; }
.manifest-list { display: grid; gap: 6px; }
.manifest-hashes { display: flex; flex-wrap: wrap; gap: 5px 14px; color: var(--muted); font-size: 12.5px; }
.manifest-hashes code { color: var(--text); }
.manifest-provenance { display: grid; gap: 6px; margin-bottom: 10px; }
.manifest-provenance-block { border: 1px solid var(--border); border-radius: 8px; background: var(--inset); padding: 7px 10px; }
.manifest-provenance-block h5 { margin: 0 0 4px; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.manifest-task { border: 1px solid var(--border); border-radius: 8px; background: var(--inset); padding: 7px 10px; }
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
  .hero-side { align-items: flex-start; }
  .hero-meta { text-align: left; }
  .panel { padding: 16px 14px; }
  .toolbar { position: static; }
  .toolbar-count { margin-left: 0; }
  .trial-meta { white-space: normal; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }
}
@media print {
  :root { color-scheme: light; --bg: #fff; --panel: #fff; --panel-strong: #f3f3f3; --border: #ccc; --border-strong: #bbb; --text: #111; --muted: #444; --faint: #666; --inset: #f7f7f7; --hover: transparent; --track: #e5e5e5; --code-bg: #f7f7f7; --code-text: #111; --sticky: #fff; --shadow: transparent; }
  body { background: #fff; color: #111; }
  .toolbar, .theme-toggle { display: none; }
  .panel, .stat, .trial, .agent-block { border-color: #ccc; background: #fff; box-shadow: none; }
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
function deferredSection(run: RunResult): string {
    const attempts = run.deferredAttempts ?? [];
    const listed = attempts.filter(isDeferredTrial);
    if (listed.length === 0) {
        return "";
    }
    const rows = listed
        .map(
            (attempt) => `
        <li class="deferred-item">
          <div><span class="pill mid">DEFERRED</span> <strong>${escapeHtml(attempt.agent)}</strong> · ${escapeHtml(attempt.taskId)} · t${escapeHtml(attempt.trial)} <span class="trial-meta">${escapeHtml(formatUtc(attempt.finishedAt))}</span></div>
          <div class="muted small">${escapeHtml(attempt.error ?? "Quota/rate limit")}</div>
        </li>`,
        )
        .join("");
    return `
  <section class="panel" aria-labelledby="deferred-title">
    <p class="panel-eyebrow">History</p>
    <div class="panel-head">
      <h2 class="panel-title" id="deferred-title">Deferred attempts</h2>
      <span class="panel-hint">${listed.length} quota/rate-limit ${listed.length === 1 ? "attempt was" : "attempts were"} deferred and retried; excluded from every metric.</span>
    </div>
    <ul class="deferred-list">${rows}
    </ul>
  </section>`;
}

export function renderReport(run: RunResult): string {
    // Defensive: legacy or hand-built runs may carry deferred attempts inside `results`.
    // Normalize them out before computing any metric or rendering the trial list.
    if (run.results.some((trial) => isDeferredTrial(trial))) {
        const scored = run.results.filter((trial) => !isDeferredTrial(trial));
        const history = run.results.filter((trial) => isDeferredTrial(trial));
        return renderReport({
            ...run,
            results: scored,
            deferredAttempts: [...history, ...(run.deferredAttempts ?? [])],
            summary: summarizeResults(scored, run.durationMs),
        });
    }
    const rollups = buildRollups(run);
    const scoredResults = run.results.filter((trial) => !isDeferredTrial(trial));
    const totalTrials = run.summary?.totalTrials ?? scoredResults.length;
    const passedTrials = run.summary?.passedTrials ?? scoredResults.filter((trial) => trial.passed).length;
    const passRate = run.summary?.passRate ?? (totalTrials > 0 ? passedTrials / totalTrials : 0);
    const cost = summarizeCost(scoredResults);
    const costCoverage = formatCostCoverage(cost);
    const inputTokens = scoredResults.reduce(
        (sum, trial) => sum + (trial.agentOutcome?.tokens?.inputTokens ?? 0),
        0,
    );
    const outputTokens = scoredResults.reduce(
        (sum, trial) => sum + (trial.agentOutcome?.tokens?.outputTokens ?? 0),
        0,
    );
    const hasAnyTokens = scoredResults.some((trial) => trial.agentOutcome?.tokens !== undefined);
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
            "Cost",
            cost.costAvailable && cost.totalCostUsd !== null ? formatUsd(cost.totalCostUsd) : "—",
            `${costCoverage} trials with cost`,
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
    <div class="hero-side">
      <button type="button" class="theme-toggle" id="theme-toggle" aria-label="Switch color theme">
        <span class="theme-icon" id="theme-icon" aria-hidden="true">&#9790;</span><span id="theme-label">Dark</span>
      </button>
      <div class="hero-meta">
        <div><span class="run-id">${escapeHtml(run.id)}</span></div>
        <div>Finished ${escapeHtml(formatUtc(run.finishedAt))} · ${escapeHtml(formatDuration(run.durationMs))}</div>
        ${run.resumedTimes ? `<div>Resumed ${run.resumedTimes} ${run.resumedTimes === 1 ? "time" : "times"} from a checkpoint</div>` : ""}
        <div class="hash">EvalForge v${escapeHtml(run.evalforgeVersion)} · schema v${escapeHtml(run.schemaVersion)}</div>
      </div>
    </div>
  </header>

  <section class="stats" aria-label="Run summary">${stats}</section>

  ${timingOverview(run)}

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
  ${deferredSection(run)}

  <section class="panel" aria-labelledby="trials-title">
    <p class="panel-eyebrow">Evidence</p>
    <div class="panel-head">
      <h2 class="panel-title" id="trials-title">Trial details</h2>
      <span class="panel-hint">Expand an agent to inspect every trial, check output, diff and transcript. Press / to search.</span>
    </div>
    ${filterToolbar(run, rollups)}
    ${agentDetails(rollups)}
  </section>

  <footer class="footer">
    <span><strong>EvalForge</strong> · local benchmark harness for coding agents</span>
    <span>Generated ${escapeHtml(generatedAt)}</span>
  </footer>
</main>
<script type="application/json" id="evalforge-run">${safeJsonForScript(run)}</script>
<script>${CLIENT_SCRIPT}</script>
</body>
</html>
`;
}
