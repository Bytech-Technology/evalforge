import type { AgentOutcome } from "../adapters/types.js";
import type { CheckResult } from "./checks.js";
import type { DiffStats } from "./sandbox.js";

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
