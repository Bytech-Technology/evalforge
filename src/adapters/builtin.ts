import { formatProcessOutput, runFile } from "../utils/process.js";
import type { AgentAdapter, AgentOutcome, AgentRunContext } from "./types.js";

export function createNoopAdapter(name: string): AgentAdapter {
    return {
        name,
        async run(): Promise<AgentOutcome> {
            return {
                status: "completed",
                durationMs: 0,
                exitCode: 0,
                transcript: "noop: no changes applied",
            };
        },
    };
}

export function createOracleAdapter(name: string): AgentAdapter {
    return {
        name,
        async run(ctx: AgentRunContext): Promise<AgentOutcome> {
            const startedAt = Date.now();
            if (!ctx.goldenPatchPath) {
                return {
                    status: "error",
                    durationMs: Date.now() - startedAt,
                    transcript: "",
                    error: `Task "${ctx.taskId}" has no goldenPatch; the oracle adapter needs one.`,
                };
            }
            const result = await runFile(
                "git",
                ["apply", "--whitespace=nowarn", "--ignore-whitespace", ctx.goldenPatchPath],
                { cwd: ctx.workdir, timeoutMs: Math.min(ctx.timeoutMs, 60_000) },
            );
            const output = formatProcessOutput(result);
            const transcript = [`$ git apply --whitespace=nowarn --ignore-whitespace <goldenPatch>`, output]
                .filter(Boolean)
                .join("\n");

            if (result.timedOut) {
                return {
                    status: "timeout",
                    durationMs: result.durationMs,
                    exitCode: result.exitCode,
                    transcript,
                    error: "git apply timed out.",
                };
            }
            if (result.exitCode !== 0) {
                return {
                    status: "error",
                    durationMs: result.durationMs,
                    exitCode: result.exitCode,
                    transcript,
                    error: `git apply failed: ${output || `exit code ${result.exitCode}`}`,
                };
            }
            return { status: "completed", durationMs: result.durationMs, exitCode: 0, transcript };
        },
    };
}
