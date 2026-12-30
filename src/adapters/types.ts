export interface AgentRunContext {
    prompt: string;
    taskId: string;
    taskName: string;
    workdir: string;
    goldenPatchPath: string | null;
    timeoutMs: number;
    trial: number;
}

export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
}

export type CostSource = "reported" | "estimated";

export interface AgentOutcome {
    status: "completed" | "error" | "timeout";
    durationMs: number;
    exitCode?: number | null;
    tokens?: TokenUsage;
    /** Cost in USD for this trial, or undefined when the adapter/provider did not provide one. */
    costUsd?: number;
    /**
     * Where `costUsd` came from. `estimated` is computed by EvalForge from token usage and
     * configured pricing; `reported` (or omitted, for older runs) is a value provided by the
     * adapter or provider. A real zero (`costUsd: 0`) is available cost, not unknown.
     */
    costSource?: CostSource;
    /** Model identifier reported by the provider, when available. */
    model?: string;
    /** Provider-reported model fingerprint (for example `system_fingerprint`), when available. */
    modelFingerprint?: string;
    transcript: string;
    /** Last stdout/stderr output when an adapter can capture it (used for errors and quota detection). */
    outputTail?: string;
    error?: string;
}

export interface AgentAdapter {
    name: string;
    run(context: AgentRunContext): Promise<AgentOutcome>;
}
