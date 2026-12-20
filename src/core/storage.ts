import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { EvalForgeError } from "../utils/errors.js";
import type { RunResult } from "./types.js";

const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function isSafeRunId(runId: string): boolean {
    return RUN_ID_PATTERN.test(runId) && !runId.includes("..");
}

export interface SavedRunInfo {
    id: string;
    startedAt: string;
    durationMs: number;
    agents: string[];
    tasks: number;
    totalTrials: number;
    passedTrials: number;
    passRate: number;
    totalCostUsd: number;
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
    const totalCostUsd = run.results.reduce(
        (sum, trial) => sum + (trial.agentOutcome?.costUsd ?? 0),
        0,
    );
    return {
        id: run.id,
        startedAt: run.startedAt,
        durationMs: run.durationMs,
        agents: run.agents ?? [],
        tasks: run.tasks?.length ?? 0,
        totalTrials: run.summary?.totalTrials ?? run.results.length,
        passedTrials: run.summary?.passedTrials ?? 0,
        passRate: run.summary?.passRate ?? 0,
        totalCostUsd,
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
