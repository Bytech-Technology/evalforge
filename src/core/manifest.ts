import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { LoadedProject, LoadedTask } from "../config/load.js";
import type { EvalForgeConfig } from "../config/schema.js";
import { runFile } from "../utils/process.js";
import type { RunManifest, RunManifestTask } from "./types.js";

function toPosixRelative(root: string, target: string): string {
    return path.relative(root, target).split(path.sep).join("/");
}

function sortDeep(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(sortDeep);
    }
    if (value !== null && typeof value === "object") {
        const source = value as Record<string, unknown>;
        const result: Record<string, unknown> = {};
        for (const key of Object.keys(source).sort()) {
            result[key] = sortDeep(source[key]);
        }
        return result;
    }
    return value;
}

const SENSITIVE_HEADER = /(auth|key|token|secret|cookie|session)/i;

/** Redacta valores de headers potencialmente sensibles antes de guardar la config en el run. */
function redactConfig(config: EvalForgeConfig): EvalForgeConfig {
    const copy = structuredClone(config);
    for (const agent of Object.values(copy.agents)) {
        if (agent.adapter !== "openai" || !agent.headers) {
            continue;
        }
        for (const key of Object.keys(agent.headers)) {
            if (SENSITIVE_HEADER.test(key)) {
                agent.headers[key] = "[redacted]";
            }
        }
    }
    return copy;
}

async function readRepoRevision(repoDir: string): Promise<string | null> {
    if (!existsSync(path.join(repoDir, ".git"))) {
        return null;
    }
    const result = await runFile("git", ["rev-parse", "HEAD"], {
        cwd: repoDir,
        timeoutMs: 10_000,
    });
    const sha = result.stdout.trim();
    return result.exitCode === 0 && sha.length > 0 ? sha : null;
}

async function manifestTask(project: LoadedProject, loaded: LoadedTask): Promise<RunManifestTask> {
    const { task } = loaded;
    const repoRevision = await readRepoRevision(loaded.repoDir);
    return {
        id: task.id,
        name: task.name,
        description: task.description,
        source: toPosixRelative(project.projectRoot, loaded.sourcePath),
        repo: task.repo,
        repoRevision,
        ...(task.goldenPatch !== undefined ? { goldenPatch: task.goldenPatch } : {}),
        prompt: task.prompt,
        setup: [...task.setup],
        checks: task.checks.map((check) => ({
            name: check.name,
            command: check.command,
            ...(check.timeoutSec !== undefined ? { timeoutSec: check.timeoutSec } : {}),
        })),
        protect: [...task.protect],
        tags: [...task.tags],
        ...(task.timeoutSec !== undefined ? { timeoutSec: task.timeoutSec } : {}),
    };
}

/** Construye el manifiesto auditable de un run (config redactada + tareas + revisión del repo). */
export async function buildRunManifest(
    project: LoadedProject,
    tasks: LoadedTask[],
): Promise<RunManifest> {
    const config = redactConfig(project.config);
    const manifestTasks = await Promise.all(tasks.map((loaded) => manifestTask(project, loaded)));
    const configHash = createHash("sha256")
        .update(JSON.stringify(sortDeep({ config, tasks: manifestTasks })))
        .digest("hex");
    return { configHash, config, tasks: manifestTasks };
}
