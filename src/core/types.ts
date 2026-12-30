import type { AgentOutcome } from "../adapters/types.js";
import type { EvalForgeConfig } from "../config/schema.js";
import type { CheckResult } from "./checks.js";
import type { DiffStats } from "./sandbox.js";

export type TrialPhase = "sandbox" | "setup" | "agent" | "protect" | "checks" | "diff";

/**
 * Desglose del tiempo de un trial. `durationMs` sigue siendo el tiempo total de pared;
 * estos valores permiten separar la latencia del agente del costo de infraestructura.
 */
export interface TrialTimings {
    sandboxMs: number;
    setupMs: number;
    agentMs: number;
    protectMs: number;
    checksMs: number;
    diffMs: number;
}

/** How many trials in a scope have a usable cost value. */
export interface CostCoverage {
    /** Trials with a numeric `costUsd` (including a real zero). */
    withCost: number;
    /** Total trials in the scope. */
    total: number;
    /** withCost / total, rounded to 4 decimals; 0 when total is 0. */
    rate: number;
}

/**
 * Explicit cost model shared by summaries, comparisons, storage and reports.
 * Unknown costs are never summed as zero: when no trial has a cost, every amount is null and
 * `costAvailable` is false; when only some trials have cost, totals cover those trials only and
 * `costCoverage` exposes the ratio.
 */
export interface CostSummary {
    costAvailable: boolean;
    costCoverage: CostCoverage;
    /** Sum of costs reported by adapters/providers; null when none were reported. */
    reportedCost: number | null;
    /** Sum of costs estimated from token usage and configured pricing; null when none were estimated. */
    estimatedCost: number | null;
    /** reportedCost + estimatedCost over trials with cost data; null when none has cost. */
    totalCostUsd: number | null;
}

export interface TrialResult {
    id: string;
    agent: string;
    taskId: string;
    taskName: string;
    trial: number;
    passed: boolean;
    /**
     * `deferred` marks an attempt aborted by a quota/rate-limit policy. Deferred attempts are
     * retried, never counted as failures and excluded from pass rate, pass@k, cost and errors.
     */
    status: "passed" | "failed" | "deferred";
    error?: string;
    checks: CheckResult[];
    agentOutcome?: AgentOutcome;
    diff: DiffStats | null;
    durationMs: number;
    /** Opcional para seguir leyendo runs guardados antes de la versión 0.2. */
    timings?: TrialTimings;
    startedAt: string;
    finishedAt: string;
    sandboxPath?: string;
}

/** True when a trial outcome was deferred by a quota/rate-limit policy and must not be scored. */
export function isDeferredTrial(trial: Pick<TrialResult, "status">): boolean {
    return trial.status === "deferred";
}

/** Why a run stopped before completing all its planned trials. */
export interface RunPauseReason {
    reason: "quota" | "limit";
    /** Human-readable explanation shown by the CLI and stored in the checkpoint. */
    message: string;
    /** Agent whose quota policy paused the run, when reason is "quota". */
    agent?: string;
    /** Policy mode that paused the run, when reason is "quota". */
    mode?: "stop" | "wait";
    /** True when `wait` mode gave up because `maxWaitSec` was exhausted. */
    waitBudgetExhausted?: boolean;
}

/** Pause metadata present on a RunResult returned for an incomplete (resumable) run. */
export interface RunPauseInfo extends RunPauseReason {
    completedTrials: number;
    totalTrials: number;
    remainingTrials: number;
    deferredTrials: number;
}

/** Persisted plan of a run: the agents, tasks and trials it was created for. */
export interface RunPlan {
    agents: string[];
    tasks: Array<{ id: string; name: string; tags: string[] }>;
    trialsPerTask: number;
}

/**
 * Incremental state stored in `<runsDir>/<runId>/checkpoint.json` while a run is incomplete.
 * The final `run.json` is only written once every planned trial has a scored result.
 */
export interface RunCheckpoint {
    version: 1;
    runId: string;
    startedAt: string;
    evalforgeVersion: string;
    plan: RunPlan;
    manifest: RunManifest;
    /** Completed, scored trials (passed/failed). Deferred attempts are kept in `deferred`. */
    results: TrialResult[];
    /** Quota-aborted attempts that were deferred and will be retried on resume. */
    deferred: TrialResult[];
    /** How many times this run has been continued with `--resume`. */
    resumedTimes: number;
    /** Wall-clock time actually spent running, excluding time paused between invocations. */
    activeDurationMs: number;
    updatedAt: string;
    /** Present when the last invocation stopped before completing the plan. */
    pause?: RunPauseInfo | null;
}

export interface AgentSummary extends CostSummary {
    agent: string;
    trials: number;
    passed: number;
    passRate: number;
    avgDurationMs: number;
    /** Promedio de `timings.agentMs`; ausente en runs anteriores a 0.2. */
    avgAgentDurationMs?: number;
    totalDurationMs: number;
    inputTokens: number;
    outputTokens: number;
    errors: number;
    /**
     * Estimador insesgado de pass@k por agente, promediado sobre las tareas:
     * passAtK[k - 1] = pass@k. Con 1 trial por tarea, passAtK = [passRate].
     */
    passAtK: number[];
}

export interface RunSummary extends CostSummary {
    totalTrials: number;
    passedTrials: number;
    passRate: number;
    durationMs: number;
    agents: AgentSummary[];
}

/** Task definition captured in a run, so a saved run is auditable without the original files. */
export interface RunManifestTask {
    id: string;
    name: string;
    description: string;
    source: string;
    repo: string;
    repoRevision: string | null;
    goldenPatch?: string;
    /** SHA-256 of the golden patch file contents when the task defines one. */
    goldenPatchHash?: string;
    prompt: string;
    setup: string[];
    checks: Array<{ name: string; command: string; timeoutSec?: number }>;
    protect: string[];
    tags: string[];
    timeoutSec?: number;
}

/** Effective repository state captured by the suite fingerprint. */
export interface RunManifestRepo {
    /** Repository path relative to the project root, using forward slashes. */
    repo: string;
    repoRevision: string | null;
    /** True when the working tree has changes that survive the sandbox exclusions; null without git. */
    dirty: boolean | null;
    /** SHA-256 over the files copied into a sandbox (excluding secrets and ignored directories). */
    contentHash: string;
}

export interface RunManifestLockfile {
    /** Lockfile path relative to the project root, using forward slashes. */
    path: string;
    sha256: string;
}

/** Environment details captured by the environment fingerprint. */
export interface RunManifestEnvironment {
    platform: string;
    arch: string;
    release: string;
    node: string;
    git: string | null;
    evalforge: string;
    lockfiles: RunManifestLockfile[];
}

/** Public, non-secret description of an agent configuration. */
export interface RunManifestAgentInfo {
    adapter: string;
    provider: string;
    model: string | null;
    command: string | null;
    /** Agent CLI version when the adapter can report it; currently null for command agents. */
    cliVersion: string | null;
    /** EvalForge version that implements the adapter. */
    adapterVersion: string;
    /** Model identifiers reported by the provider in responses, sorted and unique. */
    reportedModels?: string[];
    /** Provider-reported model fingerprints (e.g. OpenAI `system_fingerprint`), sorted and unique. */
    modelFingerprints?: string[];
}

/**
 * Self-contained provenance for a run: the effective config snapshot (sensitive auth header values
 * redacted), the resolved task definitions, repository content, environment and agent fingerprints.
 */
export interface RunManifest {
    configHash: string;
    /** SHA-256 over the evaluated suite: suite config, task definitions and repo content. */
    suiteFingerprint?: string;
    /** SHA-256 over OS, Node, Git, EvalForge and lockfile versions. */
    environmentFingerprint?: string;
    /** SHA-256 per selected agent over its sanitized configuration, adapter version and provider-reported metadata. */
    agentFingerprints?: Record<string, string>;
    /** Repository states included in the suite fingerprint. */
    repos?: RunManifestRepo[];
    environment?: RunManifestEnvironment;
    /** Public details for each selected agent. */
    agents?: Record<string, RunManifestAgentInfo>;
    config: EvalForgeConfig;
    tasks: RunManifestTask[];
}

export interface RunResult {
    id: string;
    /** v1: pre-0.2 runs; v2: timings, diffs and manifest; v3: reproducibility fingerprints. */
    schemaVersion: 1 | 2 | 3;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    evalforgeVersion: string;
    trialsPerTask: number;
    concurrency: number;
    agents: string[];
    tasks: Array<{ id: string; name: string; tags: string[] }>;
    /** Optional for runs saved before v0.2. */
    manifest?: RunManifest;
    results: TrialResult[];
    summary: RunSummary;
    /**
     * Quota-aborted attempts recorded while this run was being completed. They are historical
     * evidence only: the retried trial is in `results`, and these entries are excluded from
     * every metric.
     */
    deferredAttempts?: TrialResult[];
    /** Number of times the run was continued with `--resume`; absent when it ran in one go. */
    resumedTimes?: number;
    /**
     * Only present on incomplete results returned by a paused run (`quota` or `limit`); never
     * written to a completed run's `run.json`.
     */
    pause?: RunPauseInfo;
}
