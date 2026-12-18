import type { CommandAgentConfig } from "../config/schema.js";
import { formatDuration } from "../utils/format.js";
import { formatProcessOutput, runFile } from "../utils/process.js";
import type { AgentAdapter, AgentOutcome, AgentRunContext } from "./types.js";

export function renderCommandArgs(templateArgs: string[], ctx: AgentRunContext): string[] {
    return templateArgs.map((arg) =>
        arg
            .replaceAll("{prompt}", ctx.prompt)
            .replaceAll("{workdir}", ctx.workdir)
            .replaceAll("{taskId}", ctx.taskId)
            .replaceAll("{trial}", String(ctx.trial)),
    );
}

function previewArg(arg: string): string {
    if (arg.length <= 160) {
        return arg;
    }
    return `${arg.slice(0, 150)}... (${arg.length} chars)`;
}

export function createCommandAdapter(name: string, config: CommandAgentConfig): AgentAdapter {
    return {
        name,
        async run(ctx: AgentRunContext): Promise<AgentOutcome> {
            const args = renderCommandArgs(config.args, ctx);
            const env: NodeJS.ProcessEnv = {
                EVALFORGE_PROMPT: ctx.prompt,
                EVALFORGE_TASK_ID: ctx.taskId,
                EVALFORGE_WORKDIR: ctx.workdir,
                EVALFORGE_TRIAL: String(ctx.trial),
            };
            const result = await runFile(config.command, args, {
                cwd: ctx.workdir,
                timeoutMs: ctx.timeoutMs,
                env,
            });
            const output = formatProcessOutput(result);
            const commandLine = `$ ${config.command} ${args.map(previewArg).map((arg) => JSON.stringify(arg)).join(" ")}`.trim();
            const transcript = [commandLine, output].filter(Boolean).join("\n");

            if (result.timedOut) {
                return {
                    status: "timeout",
                    durationMs: result.durationMs,
                    exitCode: result.exitCode,
                    transcript,
                    error: `Command timed out after ${formatDuration(ctx.timeoutMs)}.`,
                };
            }
            if (result.exitCode !== 0) {
                return {
                    status: "error",
                    durationMs: result.durationMs,
                    exitCode: result.exitCode,
                    transcript,
                    error: `Command exited with code ${result.exitCode ?? "null"}${result.signal ? ` (signal ${result.signal})` : ""}.`,
                };
            }
            return {
                status: "completed",
                durationMs: result.durationMs,
                exitCode: 0,
                transcript,
            };
        },
    };
}
