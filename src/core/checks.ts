import type { CheckDefinition } from "../config/schema.js";
import { formatProcessOutput, runShell, truncateText } from "../utils/process.js";

export interface CheckResult {
    name: string;
    command: string;
    passed: boolean;
    exitCode: number | null;
    durationMs: number;
    timedOut: boolean;
    output: string;
}

export async function runChecks(
    checks: CheckDefinition[],
    cwd: string,
    options: { defaultTimeoutMs: number; maxOutputChars: number },
): Promise<CheckResult[]> {
    const results: CheckResult[] = [];
    for (const check of checks) {
        const timeoutMs =
            check.timeoutSec !== undefined ? Math.round(check.timeoutSec * 1000) : options.defaultTimeoutMs;
        const result = await runShell(check.command, { cwd, timeoutMs });
        const rawOutput = formatProcessOutput(result);
        const output = truncateText(rawOutput, options.maxOutputChars);
        results.push({
            name: check.name,
            command: check.command,
            passed: !result.timedOut && result.exitCode === 0,
            exitCode: result.exitCode,
            durationMs: result.durationMs,
            timedOut: result.timedOut,
            output,
        });
    }
    return results;
}
