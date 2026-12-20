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

export interface AgentOutcome {
    status: "completed" | "error" | "timeout";
    durationMs: number;
    exitCode?: number | null;
    tokens?: TokenUsage;
    costUsd?: number;
    /** Model identifier reported by the provider, when available. */
    model?: string;
    /** Provider-reported model fingerprint (for example `system_fingerprint`), when available. */
    modelFingerprint?: string;
    transcript: string;
    error?: string;
}

export interface AgentAdapter {
    name: string;
    run(context: AgentRunContext): Promise<AgentOutcome>;
}
