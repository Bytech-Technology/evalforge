import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LoadedProject, LoadedTask } from "../config/load.js";
import type { AgentConfig, EvalForgeConfig } from "../config/schema.js";
import { isInsideExcluded, isSandboxIgnoredSegment, resolveInsideExcludes } from "./sandbox.js";
import { runFile } from "../utils/process.js";
import { EvalForgeError } from "../utils/errors.js";
import { getVersion } from "../version.js";
import type {
    RunManifest,
    RunManifestAgentInfo,
    RunManifestEnvironment,
    RunManifestLockfile,
    RunManifestRepo,
    RunManifestTask,
    TrialResult,
} from "./types.js";

const FINGERPRINT_VERSION = 1;
const LOCKFILE_NAMES = [
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "requirements.txt",
    "poetry.lock",
    "Pipfile.lock",
    "uv.lock",
    "go.sum",
    "Cargo.lock",
    "Gemfile.lock",
    "composer.lock",
    "packages.lock.json",
] as const;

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

function sha256(value: string | Buffer): string {
    return createHash("sha256").update(value).digest("hex");
}

function compareStrings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalHash(value: unknown): string {
    return sha256(JSON.stringify(sortDeep(value)));
}

const SENSITIVE_HEADER = /(auth|key|token|secret|cookie|session)/i;
const SENSITIVE_ARG_FLAG = /^--?[a-z0-9_-]*(?:api[-_]?key|token|secret|password|passwd|auth|cookie|session)$/i;

function redactUrl(raw: string): string {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return raw;
    }
    let changed = false;
    if (url.username || url.password) {
        url.username = "redacted";
        url.password = "";
        changed = true;
    }
    for (const key of Array.from(url.searchParams.keys())) {
        if (SENSITIVE_HEADER.test(key)) {
            url.searchParams.set(key, "[redacted]");
            changed = true;
        }
    }
    return changed ? url.toString() : raw;
}

function redactArgs(args: string[]): string[] {
    const copy = [...args];
    for (let index = 0; index < copy.length; index++) {
        const arg = copy[index];
        const equals = arg.indexOf("=");
        const flag = equals === -1 ? arg : arg.slice(0, equals);
        if (!SENSITIVE_ARG_FLAG.test(flag)) {
            continue;
        }
        if (equals !== -1) {
            copy[index] = `${flag}=[redacted]`;
        } else if (index + 1 < copy.length && !copy[index + 1].startsWith("-")) {
            copy[index + 1] = "[redacted]";
            index += 1;
        }
    }
    return copy;
}

/** Redacta credenciales de headers, URLs y argumentos antes de guardar la config en el run. */
function redactConfig(config: EvalForgeConfig): EvalForgeConfig {
    const copy = structuredClone(config);
    for (const agent of Object.values(copy.agents)) {
        if (agent.adapter === "command") {
            agent.args = redactArgs(agent.args);
            continue;
        }
        if (agent.adapter !== "openai") {
            continue;
        }
        agent.baseUrl = redactUrl(agent.baseUrl);
        if (!agent.headers) {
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

async function hashFile(filePath: string): Promise<string> {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    for await (const chunk of stream) {
        hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
}

async function hashFileIfExists(filePath: string): Promise<string | undefined> {
    try {
        return await hashFile(filePath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return undefined;
        }
        throw error;
    }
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

function isRelevantGitPath(repoDir: string, relativePath: string, excludes: string[]): boolean {
    const segments = relativePath.split("/").filter((segment) => segment.length > 0);
    if (segments.length === 0) {
        return false;
    }
    if (segments.some((segment) => isSandboxIgnoredSegment(segment))) {
        return false;
    }
    return !isInsideExcluded(path.resolve(repoDir, ...segments), excludes);
}

async function readRepoDirty(repoDir: string, excludePaths: string[]): Promise<boolean | null> {
    if (!existsSync(path.join(repoDir, ".git"))) {
        return null;
    }
    const result = await runFile(
        "git",
        ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        { cwd: repoDir, timeoutMs: 30_000 },
    );
    if (result.exitCode !== 0) {
        return null;
    }
    const excludes = resolveInsideExcludes(repoDir, excludePaths);
    const tokens = result.stdout.split("\0");
    for (let index = 0; index < tokens.length; index++) {
        const entry = tokens[index];
        if (entry.length < 4) {
            continue;
        }
        const status = entry.slice(0, 2);
        const paths = [entry.slice(3)];
        if (status.includes("R") || status.includes("C")) {
            const second = tokens[index + 1];
            if (second !== undefined) {
                paths.push(second);
                index += 1;
            }
        }
        if (paths.some((item) => isRelevantGitPath(repoDir, item, excludes))) {
            return true;
        }
    }
    return false;
}

/**
 * Hashea el contenido efectivo que un sandbox copiaría: mismas exclusiones, symlinks
 * sin seguir, archivos de secretos afuera y estado dirty/untracked incluido.
 */
async function hashRepoContent(repoDir: string, excludePaths: string[]): Promise<string> {
    const excludes = resolveInsideExcludes(repoDir, excludePaths);
    const entries: string[] = [];

    const walk = async (dir: string, relDir: string): Promise<void> => {
        const dirents = await readdir(dir, { withFileTypes: true });
        dirents.sort((a, b) => compareStrings(a.name, b.name));
        for (const dirent of dirents) {
            if (isSandboxIgnoredSegment(dirent.name)) {
                continue;
            }
            const absolute = path.join(dir, dirent.name);
            if (isInsideExcluded(path.resolve(absolute), excludes)) {
                continue;
            }
            const relative = relDir ? `${relDir}/${dirent.name}` : dirent.name;
            const info = await lstat(absolute);
            if (info.isSymbolicLink()) {
                // No se sigue el enlace: se hashea el target tal como lo copia el sandbox.
                entries.push(`L\0${relative}\0${await readlink(absolute)}`);
            } else if (info.isDirectory()) {
                entries.push(`D\0${relative}`);
                await walk(absolute, relative);
            } else if (info.isFile()) {
                entries.push(`F\0${relative}\0${info.mode & 0o777}\0${await hashFile(absolute)}`);
            } else {
                entries.push(`O\0${relative}\0${info.mode & 0o777}`);
            }
        }
    };

    await walk(repoDir, "");
    entries.sort();
    return canonicalHash({ fingerprintVersion: FINGERPRINT_VERSION, entries });
}

function repoLabel(project: LoadedProject, repoDir: string): string {
    return toPosixRelative(project.projectRoot, repoDir) || ".";
}

function lockfileLabel(repo: string, name: string): string {
    return repo === "." ? name : `${repo}/${name}`;
}

async function readLockfiles(repoDir: string, repo: string): Promise<RunManifestLockfile[]> {
    const lockfiles: RunManifestLockfile[] = [];
    for (const name of LOCKFILE_NAMES) {
        const file = path.join(repoDir, name);
        const info = await lstat(file).catch(() => null);
        if (!info?.isFile()) {
            continue;
        }
        const hash = await hashFileIfExists(file);
        if (hash) {
            lockfiles.push({ path: lockfileLabel(repo, name), sha256: hash });
        }
    }
    return lockfiles.sort((a, b) => compareStrings(a.path, b.path));
}

interface RepoState {
    repo: string;
    repoDir: string;
    repoRevision: string | null;
    dirty: boolean | null;
    contentHash: string;
    lockfiles: RunManifestLockfile[];
}

async function collectRepoStates(
    project: LoadedProject,
    tasks: LoadedTask[],
): Promise<Map<string, RepoState>> {
    const repoDirs = new Map<string, string>();
    for (const loaded of tasks) {
        const repoDir = path.resolve(loaded.repoDir);
        if (!repoDirs.has(repoDir)) {
            repoDirs.set(repoDir, repoLabel(project, repoDir));
        }
    }

    const excludePaths = [
        project.tasksDir,
        project.runsDir,
        ...(project.config.sandbox?.exclude ?? []).map((item) =>
            path.resolve(project.projectRoot, item),
        ),
    ];

    const states = new Map<string, RepoState>();
    await Promise.all(
        [...repoDirs].map(async ([repoDir, repo]) => {
            const [repoRevision, dirty, contentHash, lockfiles] = await Promise.all([
                readRepoRevision(repoDir),
                readRepoDirty(repoDir, excludePaths),
                hashRepoContent(repoDir, excludePaths),
                readLockfiles(repoDir, repo),
            ]);
            states.set(repoDir, {
                repo,
                repoDir,
                repoRevision,
                dirty,
                contentHash,
                lockfiles,
            });
        }),
    );
    return states;
}

async function manifestTask(
    project: LoadedProject,
    loaded: LoadedTask,
    repoRevision: string | null,
): Promise<RunManifestTask> {
    const { task } = loaded;
    const goldenPatchHash = loaded.goldenPatchPath
        ? await hashFileIfExists(loaded.goldenPatchPath)
        : undefined;
    return {
        id: task.id,
        name: task.name,
        description: task.description,
        source: toPosixRelative(project.projectRoot, loaded.sourcePath),
        repo: task.repo,
        repoRevision,
        ...(task.goldenPatch !== undefined ? { goldenPatch: task.goldenPatch } : {}),
        ...(goldenPatchHash !== undefined ? { goldenPatchHash } : {}),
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

function agentInfo(config: AgentConfig, adapterVersion: string): RunManifestAgentInfo {
    if (config.adapter === "openai") {
        return {
            adapter: config.adapter,
            provider: "openai-compatible",
            model: config.model,
            command: null,
            cliVersion: null,
            adapterVersion,
        };
    }
    if (config.adapter === "command") {
        return {
            adapter: config.adapter,
            provider: "command",
            model: null,
            command: config.command,
            cliVersion: null,
            adapterVersion,
        };
    }
    return {
        adapter: config.adapter,
        provider: "builtin",
        model: null,
        command: null,
        cliVersion: null,
        adapterVersion,
    };
}

function fingerprintAgent(
    name: string,
    config: AgentConfig,
    info: RunManifestAgentInfo,
    adapterVersion: string,
): string {
    return canonicalHash({
        fingerprintVersion: FINGERPRINT_VERSION,
        name,
        adapter: info.adapter,
        provider: info.provider,
        model: info.model,
        command: info.command,
        cliVersion: info.cliVersion,
        reportedModels: info.reportedModels ?? [],
        modelFingerprints: info.modelFingerprints ?? [],
        config,
        adapterVersion,
    });
}

export interface BuildRunManifestOptions {
    /** Agents that participate in the run; defaults to every configured agent. */
    agentNames?: string[];
    /** EvalForge version captured in the environment and agent fingerprints. */
    version?: string;
}

/** Construye el manifiesto auditable de un run. */
export async function buildRunManifest(
    project: LoadedProject,
    tasks: LoadedTask[],
    options: BuildRunManifestOptions = {},
): Promise<RunManifest> {
    const config = redactConfig(project.config);
    const version = options.version ?? getVersion();
    const repoStates = await collectRepoStates(project, tasks);
    const manifestTasks = await Promise.all(
        tasks.map((loaded) =>
            manifestTask(
                project,
                loaded,
                repoStates.get(path.resolve(loaded.repoDir))?.repoRevision ?? null,
            ),
        ),
    );
    const configHash = canonicalHash({ config, tasks: manifestTasks });

    // La huella de la suite excluye la configuración de agentes: cambiar de modelo no debe
    // cambiar qué se evalúa, sólo la huella del agente.
    const suiteConfig = {
        version: config.version,
        tasksDir: config.tasksDir,
        runsDir: config.runsDir,
        ...(config.defaults !== undefined ? { defaults: config.defaults } : {}),
        ...(config.sandbox !== undefined ? { sandbox: config.sandbox } : {}),
    };
    const repos = [...repoStates.values()]
        .map(
            (state): RunManifestRepo => ({
                repo: state.repo,
                repoRevision: state.repoRevision,
                dirty: state.dirty,
                contentHash: state.contentHash,
            }),
        )
        .sort((a, b) => compareStrings(a.repo, b.repo));
    const suiteFingerprint = canonicalHash({
        fingerprintVersion: FINGERPRINT_VERSION,
        config: suiteConfig,
        tasks: manifestTasks,
        repos,
    });

    const lockfiles = [...repoStates.values()]
        .flatMap((state) => state.lockfiles)
        .sort((a, b) => compareStrings(a.path, b.path));
    const environment: RunManifestEnvironment = {
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        node: process.version,
        git: await readGitVersion(project.projectRoot),
        evalforge: version,
        lockfiles,
    };
    const environmentFingerprint = canonicalHash({
        fingerprintVersion: FINGERPRINT_VERSION,
        environment,
    });

    const agentNames = [...new Set(options.agentNames ?? Object.keys(config.agents))].sort();
    const agents: Record<string, RunManifestAgentInfo> = {};
    const agentFingerprints: Record<string, string> = {};
    for (const name of agentNames) {
        const agentConfig = config.agents[name];
        if (!agentConfig) {
            throw new EvalForgeError(`Unknown agent "${name}" while building the run manifest.`);
        }
        const info = agentInfo(agentConfig, version);
        agents[name] = info;
        agentFingerprints[name] = fingerprintAgent(name, agentConfig, info, version);
    }

    return {
        configHash,
        suiteFingerprint,
        environmentFingerprint,
        agentFingerprints,
        repos,
        environment,
        agents,
        config,
        tasks: manifestTasks,
    };
}

function uniqueSorted(values: Array<string | undefined>): string[] {
    return [...new Set(values.filter((value): value is string => typeof value === "string" && value.length > 0))].sort(
        compareStrings,
    );
}

/**
 * Completa la metadata de cada agente con el modelo y el fingerprint que el proveedor
 * haya informado durante los trials y recalcula su huella. No toca la suite ni el entorno.
 */
export function applyReportedAgentMetadata(manifest: RunManifest, results: TrialResult[]): RunManifest {
    if (!manifest.agents) {
        return manifest;
    }
    const agents: Record<string, RunManifestAgentInfo> = { ...manifest.agents };
    const fingerprints: Record<string, string> = { ...manifest.agentFingerprints };
    const hasFingerprints = manifest.agentFingerprints !== undefined;
    let changed = false;

    for (const [name, current] of Object.entries(manifest.agents)) {
        const outcomes = results
            .filter((trial) => trial.agent === name && trial.agentOutcome)
            .map((trial) => trial.agentOutcome!);
        const reportedModels = uniqueSorted(outcomes.map((outcome) => outcome.model));
        const modelFingerprints = uniqueSorted(outcomes.map((outcome) => outcome.modelFingerprint));
        if (reportedModels.length === 0 && modelFingerprints.length === 0) {
            continue;
        }
        const info: RunManifestAgentInfo = {
            ...current,
            ...(reportedModels.length > 0 ? { reportedModels } : {}),
            ...(modelFingerprints.length > 0 ? { modelFingerprints } : {}),
        };
        agents[name] = info;
        const agentConfig = manifest.config.agents[name];
        if (hasFingerprints && agentConfig) {
            fingerprints[name] = fingerprintAgent(name, agentConfig, info, info.adapterVersion);
        }
        changed = true;
    }

    if (!changed) {
        return manifest;
    }
    return {
        ...manifest,
        agents,
        ...(hasFingerprints ? { agentFingerprints: fingerprints } : {}),
    };
}

async function readGitVersion(cwd: string): Promise<string | null> {
    const result = await runFile("git", ["--version"], { cwd, timeoutMs: 5_000 });
    const version = result.stdout.trim();
    return result.exitCode === 0 && version.length > 0 ? version : null;
}
