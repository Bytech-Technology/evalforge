import type { AgentOutcome } from "../adapters/types.js";
import type { QuotaPolicyConfig, QuotaProbeConfig } from "../config/schema.js";
import { formatProcessOutput, runFile } from "../utils/process.js";

export interface QuotaMatch {
    /** Exact text matched by the policy pattern. */
    matched: string;
    /** Short whitespace-collapsed excerpt around the match for logs and diagnostics. */
    context: string;
}

/** Builds the RegExp from a quota policy. Throws when the pattern or flags are invalid. */
export function compileQuotaPattern(policy: Pick<QuotaPolicyConfig, "pattern" | "flags">): RegExp {
    return new RegExp(policy.pattern, policy.flags);
}

/** All agent output that can contain a quota/rate-limit message. */
export function quotaOutputText(
    outcome: Pick<AgentOutcome, "error" | "transcript" | "outputTail">,
): string {
    return [outcome.outputTail, outcome.error, outcome.transcript]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .join("\n");
}

/**
 * Returns the quota/rate-limit match for a failed agent outcome, or null when the policy does
 * not apply or the output does not match. Completed and timed-out outcomes are never treated as
 * quota events.
 */
export function findQuotaMatch(
    policy: QuotaPolicyConfig | undefined,
    outcome: Pick<AgentOutcome, "status" | "error" | "transcript" | "outputTail">,
): QuotaMatch | null {
    if (!policy || outcome.status !== "error") {
        return null;
    }
    const text = quotaOutputText(outcome);
    if (text.length === 0) {
        return null;
    }
    const regex = compileQuotaPattern(policy);
    const match = regex.exec(text);
    if (!match || match[0].length === 0) {
        return null;
    }
    const start = Math.max(0, match.index - 80);
    const end = Math.min(text.length, match.index + match[0].length + 80);
    const context = text.slice(start, end).replace(/\s+/g, " ").trim();
    return { matched: match[0], context };
}

export interface QuotaProbeResult {
    ok: boolean;
    timedOut: boolean;
    exitCode: number | null;
    output: string;
}

/** Runs the configured probe command in the project root; exit code 0 means quota recovered. */
export async function runQuotaProbe(
    probe: QuotaProbeConfig,
    cwd: string,
): Promise<QuotaProbeResult> {
    const result = await runFile(probe.command, probe.args, {
        cwd,
        timeoutMs: Math.round(probe.timeoutSec * 1000),
    });
    return {
        ok: !result.timedOut && result.exitCode === 0,
        timedOut: result.timedOut,
        exitCode: result.exitCode,
        output: formatProcessOutput(result),
    };
}

export function sleep(ms: number): Promise<void> {
    if (!(ms > 0)) {
        return Promise.resolve();
    }
    return new Promise((resolve) => setTimeout(resolve, ms));
}
