import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { EvalForgeError } from "../utils/errors.js";
import { summarizeCost } from "./cost.js";
import type { CostSummary, RunCheckpoint, RunResult } from "./types.js";

const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function isSafeRunId(runId: string): boolean {
    return RUN_ID_PATTERN.test(runId) && !runId.includes("..");
}

export interface SavedRunInfo extends CostSummary {
    id: string;
    startedAt: string;
    durationMs: number;
    agents: string[];
    tasks: number;
    totalTrials: number;
    passedTrials: number;
    passRate: number;
    trialsPerTask: number;
    /** Suite fingerprint for v0.3+ runs; null for older runs. */
    suiteFingerprint: string | null;
    /** Environment fingerprint for v0.3+ runs; null for older runs. */
    environmentFingerprint: string | null;
    /** Per-agent fingerprints for v0.3+ runs; null for older runs. */
    agentFingerprints: Record<string, string> | null;
}

/** Escribe un archivo de forma atómica (tmp + rename) para no dejar runs a medio guardar. */
export async function writeFileAtomic(filePath: string, data: string): Promise<void> {
    const dir = path.dirname(filePath);
    await mkdir(dir, { recursive: true });
    const tmp = path.join(
        dir,
        `.${path.basename(filePath)}.${randomBytes(4).toString("hex")}.tmp`,
    );
    await writeFile(tmp, data, "utf8");
    await rename(tmp, filePath);
}

/** Directorio de un run validando el id para que no pueda escapar de runsDir. */
export function runDir(runsDir: string, runId: string): string {
    if (!isSafeRunId(runId)) {
        throw new EvalForgeError(`Invalid run id "${runId}".`);
    }
    return path.join(path.resolve(runsDir), runId);
}

export async function saveRun(runsDir: string, run: RunResult): Promise<string> {
    const dir = runDir(runsDir, run.id);
    await writeFileAtomic(path.join(dir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
    return dir;
}

export async function loadRun(runsDir: string, runId: string): Promise<RunResult> {
    const file = path.join(runDir(runsDir, runId), "run.json");
    let raw: string;
    try {
        raw = await readFile(file, "utf8");
    } catch {
        throw new EvalForgeError(`Run "${runId}" not found in ${path.resolve(runsDir)}.`);
    }
    try {
        const parsed = JSON.parse(raw) as RunResult;
        if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.results)) {
            throw new Error("missing results array");
        }
        return parsed;
    } catch (error) {
        throw new EvalForgeError(`Run "${runId}" is corrupted: ${(error as Error).message}`);
    }
}

function toInfo(run: RunResult): SavedRunInfo {
    return {
        id: run.id,
        startedAt: run.startedAt,
        durationMs: run.durationMs,
        agents: run.agents ?? [],
        tasks: run.tasks?.length ?? 0,
        totalTrials: run.summary?.totalTrials ?? run.results.length,
        passedTrials: run.summary?.passedTrials ?? 0,
        passRate: run.summary?.passRate ?? 0,
        ...summarizeCost(run.results),
        trialsPerTask: run.trialsPerTask ?? 1,
        suiteFingerprint: run.manifest?.suiteFingerprint ?? null,
        environmentFingerprint: run.manifest?.environmentFingerprint ?? null,
        agentFingerprints: run.manifest?.agentFingerprints ?? null,
    };
}

/** Lista los runs guardados, del más reciente al más viejo. Ignora carpetas corruptas. */
export async function listRuns(runsDir: string): Promise<SavedRunInfo[]> {
    const root = path.resolve(runsDir);
    if (!existsSync(root)) {
        return [];
    }
    let entries: string[];
    try {
        entries = (await readdir(root, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
    } catch {
        return [];
    }

    const infos: SavedRunInfo[] = [];
    for (const entry of entries) {
        if (!isSafeRunId(entry)) {
            continue;
        }
        try {
            const raw = await readFile(path.join(root, entry, "run.json"), "utf8");
            const parsed = JSON.parse(raw) as RunResult;
            if (
                parsed === null ||
                typeof parsed !== "object" ||
                !Array.isArray(parsed.results) ||
                typeof parsed.id !== "string"
            ) {
                continue;
            }
            infos.push(toInfo(parsed));
        } catch {
            // Carpeta sin run.json o con JSON inválido: se ignora.
        }
    }

    infos.sort((a, b) =>
        a.startedAt === b.startedAt
            ? b.id.localeCompare(a.id)
            : b.startedAt.localeCompare(a.startedAt),
    );
    return infos;
}

export async function getLatestRun(runsDir: string): Promise<SavedRunInfo | null> {
    const runs = await listRuns(runsDir);
    return runs[0] ?? null;
}

/** Summary of an incomplete run checkpoint that can be continued with `--resume`. */
export interface ResumableRunInfo {
    id: string;
    startedAt: string;
    updatedAt: string;
    agents: string[];
    tasks: number;
    trialsPerTask: number;
    totalTrials: number;
    completedTrials: number;
    deferredTrials: number;
    pauseReason: "quota" | "limit" | null;
    /** Populated when the last pause was caused by an agent's quota policy. */
    pausedAgent: string | null;
}

export function checkpointPath(runsDir: string, runId: string): string {
    return path.join(runDir(runsDir, runId), "checkpoint.json");
}

/** Writes the resumable state atomically. The final `run.json` is only written by saveRun(). */
export async function writeCheckpoint(runsDir: string, checkpoint: RunCheckpoint): Promise<string> {
    const file = checkpointPath(runsDir, checkpoint.runId);
    await writeFileAtomic(file, `${JSON.stringify(checkpoint, null, 2)}\n`);
    return file;
}

function parseCheckpoint(raw: string, runId: string): RunCheckpoint {
    let parsed: RunCheckpoint;
    try {
        parsed = JSON.parse(raw) as RunCheckpoint;
    } catch (error) {
        throw new EvalForgeError(
            `Checkpoint for run "${runId}" is corrupted: ${(error as Error).message}`,
        );
    }
    if (
        parsed === null ||
        typeof parsed !== "object" ||
        parsed.version !== 1 ||
        parsed.runId !== runId ||
        parsed.plan === null ||
        typeof parsed.plan !== "object" ||
        !Array.isArray(parsed.plan.agents) ||
        !Array.isArray(parsed.plan.tasks) ||
        typeof parsed.plan.trialsPerTask !== "number" ||
        !Array.isArray(parsed.results) ||
        (parsed.deferred !== undefined && !Array.isArray(parsed.deferred)) ||
        parsed.manifest === null ||
        typeof parsed.manifest !== "object"
    ) {
        throw new EvalForgeError(`Checkpoint for run "${runId}" is corrupted: invalid shape.`);
    }
    if (typeof parsed.startedAt !== "string") {
        throw new EvalForgeError(
            `Checkpoint for run "${runId}" is corrupted: missing startedAt.`,
        );
    }
    // Tolerate checkpoints written before optional counters existed.
    parsed.deferred = parsed.deferred ?? [];
    parsed.resumedTimes = typeof parsed.resumedTimes === "number" ? parsed.resumedTimes : 0;
    parsed.activeDurationMs =
        typeof parsed.activeDurationMs === "number" ? parsed.activeDurationMs : 0;
    parsed.updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : parsed.startedAt;
    return parsed;
}

export async function loadCheckpoint(runsDir: string, runId: string): Promise<RunCheckpoint> {
    if (existsSync(path.join(runDir(runsDir, runId), "run.json"))) {
        throw new EvalForgeError(`Run "${runId}" is already complete; nothing to resume.`);
    }
    const file = checkpointPath(runsDir, runId);
    let raw: string;
    try {
        raw = await readFile(file, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            if (existsSync(path.join(runDir(runsDir, runId), "run.json"))) {
                throw new EvalForgeError(`Run "${runId}" is already complete; nothing to resume.`);
            }
            throw new EvalForgeError(
                `No resumable checkpoint found for run "${runId}" in ${path.resolve(runsDir)}.`,
            );
        }
        throw error;
    }
    return parseCheckpoint(raw, runId);
}

/** Removes the checkpoint of a run that has been finalized (no-op when absent). */
export async function deleteCheckpoint(runsDir: string, runId: string): Promise<void> {
    await rm(checkpointPath(runsDir, runId), { force: true });
}

/**
 * Lists incomplete runs that have a valid checkpoint, newest first. Complete runs (with a
 * `run.json`) and corrupt checkpoints are ignored, so callers such as `runs` never break.
 */
export async function listResumableRuns(runsDir: string): Promise<ResumableRunInfo[]> {
    const root = path.resolve(runsDir);
    if (!existsSync(root)) {
        return [];
    }
    let entries: string[];
    try {
        entries = (await readdir(root, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
    } catch {
        return [];
    }

    const infos: ResumableRunInfo[] = [];
    for (const entry of entries) {
        if (!isSafeRunId(entry) || existsSync(path.join(root, entry, "run.json"))) {
            continue;
        }
        try {
            const raw = await readFile(path.join(root, entry, "checkpoint.json"), "utf8");
            const checkpoint = parseCheckpoint(raw, entry);
            const totalTrials =
                checkpoint.plan.tasks.length *
                checkpoint.plan.agents.length *
                checkpoint.plan.trialsPerTask;
            infos.push({
                id: checkpoint.runId,
                startedAt: checkpoint.startedAt,
                updatedAt: checkpoint.updatedAt,
                agents: checkpoint.plan.agents,
                tasks: checkpoint.plan.tasks.length,
                trialsPerTask: checkpoint.plan.trialsPerTask,
                totalTrials,
                completedTrials: checkpoint.results.length,
                deferredTrials: checkpoint.deferred.length,
                pauseReason: checkpoint.pause?.reason ?? null,
                pausedAgent: checkpoint.pause?.agent ?? null,
            });
        } catch {
            // Carpeta sin checkpoint válido: se ignora.
        }
    }
    infos.sort((a, b) =>
        a.startedAt === b.startedAt
            ? b.id.localeCompare(a.id)
            : b.startedAt.localeCompare(a.startedAt),
    );
    return infos;
}

export async function getLatestResumableRun(runsDir: string): Promise<ResumableRunInfo | null> {
    const runs = await listResumableRuns(runsDir);
    return runs[0] ?? null;
}
