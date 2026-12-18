import type { AgentOutcome } from "../adapters/types.js";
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

export interface TrialResult {
    id: string;
    agent: string;
    taskId: string;
    taskName: string;
    trial: number;
    passed: boolean;
    status: "passed" | "failed";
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

export interface AgentSummary {
    agent: string;
    trials: number;
    passed: number;
    passRate: number;
    avgDurationMs: number;
    /** Promedio de `timings.agentMs`; ausente en runs anteriores a 0.2. */
    avgAgentDurationMs?: number;
    totalDurationMs: number;
    totalCostUsd: number;
    inputTokens: number;
    outputTokens: number;
    errors: number;
    /**
     * Estimador insesgado de pass@k por agente, promediado sobre las tareas:
     * passAtK[k - 1] = pass@k. Con 1 trial por tarea, passAtK = [passRate].
     */
    passAtK: number[];
}

export interface RunSummary {
    totalTrials: number;
    passedTrials: number;
    passRate: number;
    durationMs: number;
    agents: AgentSummary[];
}

export interface RunResult {
    id: string;
    schemaVersion: 1;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    evalforgeVersion: string;
    trialsPerTask: number;
    concurrency: number;
    agents: string[];
    tasks: Array<{ id: string; name: string; tags: string[] }>;
    results: TrialResult[];
    summary: RunSummary;
}
