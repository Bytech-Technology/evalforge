import { summarizeCost } from "./cost.js";
import {
    isDeferredTrial,
    type CostSummary,
    type RunManifestTask,
    type RunResult,
    type TrialResult,
} from "./types.js";

export interface CompareMetrics extends CostSummary {
    totalTrials: number;
    passedTrials: number;
    passRate: number;
    durationMs: number;
    avgAgentDurationMs: number | null;
}

export interface AgentSideMetrics extends CostSummary {
    trials: number;
    passed: number;
    passRate: number;
    avgDurationMs: number;
    avgAgentDurationMs: number | null;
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

export type SuiteCompatibility = "match" | "mismatch" | "unknown";

export interface TaskDefinitionChange {
    taskId: string;
    name: string;
    status: "added" | "removed" | "modified";
    /** For modified tasks: semantic task fields that differ between the two definitions. */
    changedFields?: string[];
}

export interface RunComparison {
    baseId: string;
    candidateId: string;
    baseVersion: string;
    candidateVersion: string;
    /** Suite fingerprint recorded by each run (v0.3+); null for legacy runs. */
    baseSuiteFingerprint: string | null;
    candidateSuiteFingerprint: string | null;
    /**
     * `match`: both runs have the same suiteFingerprint. `mismatch`: both have fingerprints and
     * they differ. `unknown`: at least one run predates fingerprints, so compatibility cannot be
     * proven.
     */
    suiteCompatibility: SuiteCompatibility;
    /**
     * True when the evaluated suite changed: differing suite fingerprints, or added, removed or
     * modified task definitions. When true, overall deltas are informational only and per-task
     * rows cover just common, unmodified tasks.
     */
    benchmarkChanged: boolean;
    base: CompareMetrics;
    candidate: CompareMetrics;
    deltaPassRate: number;
    deltaDurationMs: number;
    deltaCostUsd: number | null;
    agents: AgentCompareRow[];
    tasks: TaskCompareRow[];
    taskChanges: TaskDefinitionChange[];
    regressions: TaskCompareRow[];
    improvements: TaskCompareRow[];
}

const EPSILON = 1e-9;

const TASK_COMPARED_FIELDS = [
    "name",
    "description",
    "source",
    "repo",
    "repoRevision",
    "goldenPatch",
    "prompt",
    "setup",
    "checks",
    "protect",
    "tags",
    "timeoutSec",
] as const;

interface TaskSnapshot {
    id: string;
    name: string;
    definition: RunManifestTask | null;
}

function round4(value: number): number {
    return Math.round(value * 10_000) / 10_000;
}

function scoredTrials(trials: TrialResult[]): TrialResult[] {
    return trials.filter((trial) => !isDeferredTrial(trial));
}

function sideMetrics(run: RunResult): CompareMetrics {
    const trials = scoredTrials(run.results);
    const total = trials.length;
    const passed = trials.filter((trial) => trial.passed).length;
    const timed = trials.filter((trial) => trial.timings !== undefined);
    return {
        ...summarizeCost(trials),
        totalTrials: total,
        passedTrials: passed,
        passRate: total > 0 ? passed / total : 0,
        durationMs: run.durationMs,
        avgAgentDurationMs:
            timed.length > 0
                ? timed.reduce((sum, trial) => sum + (trial.timings?.agentMs ?? 0), 0) /
                  timed.length
                : null,
    };
}

function agentSide(rawTrials: TrialResult[]): AgentSideMetrics {
    const trials = scoredTrials(rawTrials);
    const total = trials.length;
    const passed = trials.filter((trial) => trial.passed).length;
    const timed = trials.filter((trial) => trial.timings !== undefined);
    return {
        ...summarizeCost(trials),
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
    };
}

function taskSnapshots(run: RunResult): Map<string, TaskSnapshot> {
    const snapshots = new Map<string, TaskSnapshot>();
    for (const task of run.tasks ?? []) {
        snapshots.set(task.id, { id: task.id, name: task.name, definition: null });
    }
    for (const trial of run.results) {
        if (isDeferredTrial(trial)) {
            continue;
        }
        if (!snapshots.has(trial.taskId)) {
            snapshots.set(trial.taskId, {
                id: trial.taskId,
                name: trial.taskName || trial.taskId,
                definition: null,
            });
        }
    }
    for (const task of run.manifest?.tasks ?? []) {
        snapshots.set(task.id, { id: task.id, name: task.name, definition: task });
    }
    return snapshots;
}

function taskFieldValue(task: RunManifestTask, field: (typeof TASK_COMPARED_FIELDS)[number]): unknown {
    switch (field) {
        case "description":
            return task.description ?? "";
        case "source":
            return task.source ?? "";
        case "goldenPatch":
            return task.goldenPatch ?? null;
        case "setup":
            return task.setup ?? [];
        case "checks":
            return (task.checks ?? []).map((check) => ({
                name: check.name,
                command: check.command,
                timeoutSec: check.timeoutSec ?? null,
            }));
        case "protect":
            return task.protect ?? [];
        case "tags":
            return task.tags ?? [];
        case "timeoutSec":
            return task.timeoutSec ?? null;
        default:
            return task[field] ?? null;
    }
}

function changedTaskFields(base: RunManifestTask, candidate: RunManifestTask): string[] {
    const changed: string[] = [];
    for (const field of TASK_COMPARED_FIELDS) {
        if (JSON.stringify(taskFieldValue(base, field)) !== JSON.stringify(taskFieldValue(candidate, field))) {
            changed.push(field);
        }
    }
    // v0.2 manifests do not record goldenPatchHash; only compare it when both runs have it.
    if (
        base.goldenPatchHash !== undefined &&
        candidate.goldenPatchHash !== undefined &&
        base.goldenPatchHash !== candidate.goldenPatchHash
    ) {
        changed.push("goldenPatchHash");
    }
    return changed;
}

function suiteFingerprintOf(run: RunResult): string | null {
    const value = run.manifest?.suiteFingerprint;
    return typeof value === "string" && value.length > 0 ? value : null;
}

function diffTaskDefinitions(
    base: Map<string, TaskSnapshot>,
    candidate: Map<string, TaskSnapshot>,
): TaskDefinitionChange[] {
    const changes: TaskDefinitionChange[] = [];
    const ids = [...new Set([...base.keys(), ...candidate.keys()])].sort((a, b) => a.localeCompare(b));
    for (const id of ids) {
        const left = base.get(id);
        const right = candidate.get(id);
        if (!left && right) {
            changes.push({ taskId: id, name: right.name, status: "added" });
            continue;
        }
        if (left && !right) {
            changes.push({ taskId: id, name: left.name, status: "removed" });
            continue;
        }
        if (left?.definition && right?.definition) {
            const changedFields = changedTaskFields(left.definition, right.definition);
            if (changedFields.length > 0) {
                changes.push({
                    taskId: id,
                    name: right.name,
                    status: "modified",
                    changedFields,
                });
            }
        }
    }
    return changes;
}

/**
 * Compara dos runs guardados: métricas globales, por agente y por agente+tarea.
 * Verifica la compatibilidad de la suite (suiteFingerprint) antes de comparar y no suma costos
 * desconocidos como cero.
 */
export function compareRuns(base: RunResult, candidate: RunResult): RunComparison {
    const baseMetrics = sideMetrics(base);
    const candidateMetrics = sideMetrics(candidate);

    const baseFingerprint = suiteFingerprintOf(base);
    const candidateFingerprint = suiteFingerprintOf(candidate);
    const suiteCompatibility: SuiteCompatibility =
        baseFingerprint && candidateFingerprint
            ? baseFingerprint === candidateFingerprint
                ? "match"
                : "mismatch"
            : "unknown";

    const baseTaskSnapshots = taskSnapshots(base);
    const candidateTaskSnapshots = taskSnapshots(candidate);
    const taskChanges = diffTaskDefinitions(baseTaskSnapshots, candidateTaskSnapshots);
    const benchmarkChanged = suiteCompatibility === "mismatch" || taskChanges.length > 0;
    const modifiedTaskIds = new Set(
        taskChanges.filter((change) => change.status === "modified").map((change) => change.taskId),
    );
    const commonTaskIds = new Set(
        [...baseTaskSnapshots.keys()].filter((id) => candidateTaskSnapshots.has(id)),
    );
    const comparableTaskIds = benchmarkChanged
        ? new Set([...commonTaskIds].filter((id) => !modifiedTaskIds.has(id)))
        : commonTaskIds;

    const baseScored = scoredTrials(base.results);
    const candidateScored = scoredTrials(candidate.results);
    // Only agents with at least one scored trial appear; an agent whose only attempts were
    // deferred has no comparable data.
    const scoredAgents = new Set([
        ...baseScored.map((trial) => trial.agent),
        ...candidateScored.map((trial) => trial.agent),
    ]);
    const configuredOrder = [...(base.agents ?? []), ...(candidate.agents ?? [])];
    const agentNames = [
        ...new Set([
            ...configuredOrder.filter((agent) => scoredAgents.has(agent)),
            ...scoredAgents,
        ]),
    ];
    const agents: AgentCompareRow[] = agentNames
        .map((agent) => ({
            agent,
            base: agentSide(baseScored.filter((trial) => trial.agent === agent)),
            candidate: agentSide(candidateScored.filter((trial) => trial.agent === agent)),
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
            if (isDeferredTrial(trial)) {
                continue;
            }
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
    const keys = [...new Set([...baseTasks.keys(), ...candidateTasks.keys()])].filter((key) => {
        const taskId = candidateTasks.get(key)?.taskId ?? baseTasks.get(key)!.taskId;
        return comparableTaskIds.has(taskId);
    });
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

    const deltaCostUsd =
        baseMetrics.totalCostUsd !== null && candidateMetrics.totalCostUsd !== null
            ? candidateMetrics.totalCostUsd - baseMetrics.totalCostUsd
            : null;

    return {
        baseId: base.id,
        candidateId: candidate.id,
        baseVersion: base.evalforgeVersion,
        candidateVersion: candidate.evalforgeVersion,
        baseSuiteFingerprint: baseFingerprint,
        candidateSuiteFingerprint: candidateFingerprint,
        suiteCompatibility,
        benchmarkChanged,
        base: baseMetrics,
        candidate: candidateMetrics,
        deltaPassRate: round4(candidateMetrics.passRate - baseMetrics.passRate),
        deltaDurationMs: candidateMetrics.durationMs - baseMetrics.durationMs,
        deltaCostUsd,
        agents,
        tasks,
        taskChanges,
        regressions: tasks.filter((task) => task.status === "regressed"),
        improvements: tasks.filter((task) => task.status === "improved"),
    };
}
