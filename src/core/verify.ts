import { existsSync } from "node:fs";
import path from "node:path";
import type { LoadedProject, LoadedTask } from "../config/load.js";
import { resolveRuntimeDefaults } from "../config/schema.js";
import {
    formatProcessOutput,
    runFile,
    runShell,
    truncateText,
} from "../utils/process.js";
import { runChecks } from "./checks.js";
import { commitBaseline, createSandbox, type Sandbox } from "./sandbox.js";

export interface VerifyTaskResult {
    taskId: string;
    ok: boolean;
    durationMs: number;
    error?: string;
    failedChecks?: string[];
}

async function verifyTask(project: LoadedProject, loaded: LoadedTask): Promise<VerifyTaskResult> {
    const { task, repoDir, goldenPatchPath } = loaded;
    const startedAt = Date.now();
    const fail = (error: string, failedChecks?: string[]): VerifyTaskResult => ({
        taskId: task.id,
        ok: false,
        durationMs: Date.now() - startedAt,
        error,
        ...(failedChecks ? { failedChecks } : {}),
    });

    if (!existsSync(repoDir)) {
        return fail(`repo directory not found: ${repoDir}`);
    }
    if (!goldenPatchPath) {
        return fail("task has no goldenPatch; cannot verify it is solvable");
    }
    if (!existsSync(goldenPatchPath)) {
        return fail(`goldenPatch not found: ${goldenPatchPath}`);
    }

    const runtime = resolveRuntimeDefaults(project.config);
    const extraExcludes = (project.config.sandbox?.exclude ?? []).map((item) =>
        path.resolve(project.projectRoot, item),
    );
    let sandbox: Sandbox | null = null;
    try {
        sandbox = await createSandbox({
            repoDir,
            excludePaths: [project.tasksDir, project.runsDir, ...extraExcludes],
            linkNodeModules: runtime.linkNodeModules,
        });

        for (const command of task.setup) {
            const setup = await runShell(command, {
                cwd: sandbox.dir,
                timeoutMs: Math.round(runtime.setupTimeoutSec * 1000),
            });
            if (setup.timedOut || setup.exitCode !== 0) {
                const output = truncateText(formatProcessOutput(setup), 400);
                return fail(
                    `Setup command failed (exit ${setup.exitCode ?? "null"}${
                        setup.timedOut ? ", timed out" : ""
                    }): ${command}${output ? ` — ${output}` : ""}`,
                );
            }
        }
        if (task.setup.length > 0) {
            sandbox.baselineSha = (await commitBaseline(sandbox.dir)) ?? sandbox.baselineSha;
        }

        const apply = await runFile(
            "git",
            ["apply", "--whitespace=nowarn", "--ignore-whitespace", goldenPatchPath],
            { cwd: sandbox.dir, timeoutMs: 60_000 },
        );
        if (apply.timedOut || apply.exitCode !== 0) {
            const output = truncateText(formatProcessOutput(apply), 400);
            return fail(
                `goldenPatch did not apply (exit ${apply.exitCode ?? "null"}${
                    apply.timedOut ? ", timed out" : ""
                })${output ? `: ${output}` : ""}`,
            );
        }

        const checks = await runChecks(task.checks, sandbox.dir, {
            defaultTimeoutMs: Math.round(runtime.timeoutSec * 1000),
            maxOutputChars: runtime.maxOutputChars,
        });
        const failed = checks.filter((check) => !check.passed);
        if (failed.length > 0) {
            const first = failed[0];
            const output = truncateText(first.output.trim(), 300);
            const label = first.timedOut ? "timed out" : `exit ${first.exitCode ?? "null"}`;
            return fail(
                `check "${first.name}" failed (${label})${output ? `: ${output}` : ""}`,
                failed.map((check) => check.name),
            );
        }
        return { taskId: task.id, ok: true, durationMs: Date.now() - startedAt };
    } catch (error) {
        return fail(`Harness error: ${(error as Error).message}`);
    } finally {
        if (sandbox) {
            await sandbox.cleanup().catch(() => {});
        }
    }
}

/** Verifica cada tarea en un sandbox: setup, goldenPatch debe aplicar y todos los checks deben pasar. */
export async function verifyTasks(project: LoadedProject): Promise<VerifyTaskResult[]> {
    const results: VerifyTaskResult[] = [];
    for (const loaded of project.tasks) {
        results.push(await verifyTask(project, loaded));
    }
    return results;
}
