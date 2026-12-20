import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { formatProcessOutput, runFile, type ProcessResult } from "../utils/process.js";

export interface SandboxOptions {
    repoDir: string;
    /** Rutas absolutas (tareas, runs, exclusiones de config) que no deben copiarse. */
    excludePaths?: string[];
    linkNodeModules?: boolean;
}

export interface Sandbox {
    dir: string;
    /** SHA del commit que representa el estado base (repo + setup) sobre el que se mide el diff. */
    baselineSha: string | null;
    cleanup(): Promise<void>;
}

export interface DiffFileStat {
    path: string;
    insertions: number;
    deletions: number;
    binary: boolean;
    /** Unified diff for this file (only present when patch capture is enabled). */
    patch?: string;
    /** True when `patch` was shortened because it exceeded the per-file limits. */
    patchTruncated?: boolean;
}

export interface DiffStatsOptions {
    /** Include per-file unified diff hunks in `files[].patch`. */
    patch?: boolean;
    /** Per-file byte budget for `patch` (default 24 KiB). */
    maxPatchBytes?: number;
    /** Per-file line budget for `patch` (default 400 lines). */
    maxPatchLines?: number;
}

const DEFAULT_MAX_PATCH_BYTES = 24 * 1024;
const DEFAULT_MAX_PATCH_LINES = 400;
const PATCH_MAX_BUFFER = 8 * 1024 * 1024;

export interface DiffStats {
    filesChanged: number;
    insertions: number;
    deletions: number;
    files: DiffFileStat[];
}

const SKIPPED_SEGMENTS = new Set([".git", ".evalforge", "node_modules"]);

/** Archivos de secretos que nunca se copian al sandbox (salvo plantillas .example/.sample/.template). */
export function isSecretEnvFile(segment: string): boolean {
    if (segment === ".env") {
        return true;
    }
    if (!segment.startsWith(".env.")) {
        return false;
    }
    return !/\.(example|sample|template|dist)$/i.test(segment);
}

/** Segmentos que el sandbox nunca copia; el manifiesto usa la misma regla para hashear. */
export function isSandboxIgnoredSegment(segment: string): boolean {
    return SKIPPED_SEGMENTS.has(segment) || isSecretEnvFile(segment);
}

/** Resuelve exclusiones absolutas que caen dentro del repositorio, sin incluir el root. */
export function resolveInsideExcludes(repoDir: string, excludePaths: string[] = []): string[] {
    const root = path.resolve(repoDir);
    return excludePaths
        .map((item) => path.resolve(item))
        .filter((item) => item !== root && item.startsWith(root + path.sep));
}

export function isInsideExcluded(target: string, excludes: string[]): boolean {
    return excludes.some((ex) => target === ex || target.startsWith(ex + path.sep));
}

export async function createSandbox(options: SandboxOptions): Promise<Sandbox> {
    const repoDir = path.resolve(options.repoDir);
    if (!existsSync(repoDir)) {
        throw new Error(`Repository directory not found: ${repoDir}`);
    }

    const insideExcludes = resolveInsideExcludes(repoDir, options.excludePaths);

    const base = await mkdtemp(path.join(os.tmpdir(), "evalforge-"));
    const dir = path.join(base, "workspace");

    try {
        await cp(repoDir, dir, {
            recursive: true,
            force: true,
            dereference: false,
            verbatimSymlinks: true,
            filter: (source) => {
                const resolved = path.resolve(source);
                if (isInsideExcluded(resolved, insideExcludes)) {
                    return false;
                }
                const rel = path.relative(repoDir, resolved);
                if (rel === "") {
                    return true;
                }
                return !rel
                    .split(path.sep)
                    .some((segment) => isSandboxIgnoredSegment(segment));
            },
        });

        if (options.linkNodeModules !== false) {
            const sourceModules = path.join(repoDir, "node_modules");
            const targetModules = path.join(dir, "node_modules");
            if (existsSync(sourceModules) && !existsSync(targetModules)) {
                try {
                    await symlink(sourceModules, targetModules, process.platform === "win32" ? "junction" : "dir");
                } catch {
                    // El enlace es una optimización: si falla, los checks pueden instalar deps con setup.
                }
            }
        }

        const baselineSha = await initGitBaseline(dir);
        return {
            dir,
            baselineSha,
            cleanup: async () => {
                await rm(base, { recursive: true, force: true });
            },
        };
    } catch (error) {
        await rm(base, { recursive: true, force: true });
        throw error;
    }
}

async function initGitBaseline(dir: string): Promise<string | null> {
    const init = await runFile("git", ["init", "-q"], { cwd: dir, timeoutMs: 30_000 });
    if (init.exitCode !== 0) {
        return null;
    }
    // Escribir la configuración local de una sola vez evita 6 procesos de git por sandbox.
    // Git acepta secciones repetidas; los valores posteriores tienen prioridad.
    const gitConfig = [
        "[user]",
        "\temail = sandbox@evalforge.local",
        "\tname = EvalForge Sandbox",
        "[commit]",
        "\tgpgsign = false",
        "[tag]",
        "\tgpgsign = false",
        "[core]",
        "\tautocrlf = false",
        "\tsafecrlf = false",
        "\tquotepath = false",
        "",
    ].join("\n");
    try {
        await writeFile(path.join(dir, ".git", "config"), gitConfig, { flag: "a" });
    } catch {
        // Fallback: si el archivo no se puede escribir directamente, usar git config.
        const settings: Array<[string, string]> = [
            ["user.email", "sandbox@evalforge.local"],
            ["user.name", "EvalForge Sandbox"],
            ["commit.gpgsign", "false"],
            ["tag.gpgsign", "false"],
            ["core.autocrlf", "false"],
            ["core.safecrlf", "false"],
            ["core.quotepath", "false"],
        ];
        for (const [key, value] of settings) {
            await runFile("git", ["config", key, value], { cwd: dir, timeoutMs: 10_000 });
        }
    }
    try {
        await mkdir(path.join(dir, ".git", "info"), { recursive: true });
        await writeFile(
            path.join(dir, ".git", "info", "exclude"),
            ["node_modules", ".evalforge/", "coverage/"].join("\n") + "\n",
            { flag: "a" },
        );
    } catch {
        // Sin exclude el baseline sigue funcionando; solo se ensucia el diff si hay node_modules.
    }
    return commitBaseline(dir);
}

async function resolveHead(dir: string): Promise<string | null> {
    const head = await runFile("git", ["rev-parse", "HEAD"], { cwd: dir, timeoutMs: 10_000 });
    const sha = head.stdout.trim();
    return head.exitCode === 0 && sha.length > 0 ? sha : null;
}

/** Registra el estado actual del sandbox como baseline del diff (después de setup). */
export async function commitBaseline(dir: string): Promise<string | null> {
    if (!existsSync(path.join(dir, ".git"))) {
        return null;
    }
    await runFile("git", ["add", "-A"], { cwd: dir, timeoutMs: 60_000 });
    await runFile("git", ["commit", "-q", "--allow-empty", "--no-verify", "-m", "evalforge baseline"], {
        cwd: dir,
        timeoutMs: 60_000,
    });
    return resolveHead(dir);
}

export interface RestoreResult {
    ok: boolean;
    output: string;
}

/**
 * Restaura rutas protegidas al estado del baseline. Se usa antes de correr los checks
 * para que un agente no pueda "aprobar" editando o borrando los tests.
 */
export async function restoreBaselinePaths(
    dir: string,
    baselineSha: string | null,
    protectedPaths: string[],
): Promise<RestoreResult> {
    if (!existsSync(path.join(dir, ".git"))) {
        return { ok: false, output: "the sandbox is not a git repository" };
    }
    if (protectedPaths.length === 0) {
        return { ok: true, output: "" };
    }
    const ref = baselineSha ?? "HEAD";
    const notMatched = /did not match any file\(s\) known to git/i;
    const git = (args: string[]): Promise<ProcessResult> =>
        runFile("git", args, { cwd: dir, timeoutMs: 60_000 });

    // Camino rápido: todas las rutas existen en el baseline. Tres procesos en total
    // en lugar de tres por cada ruta protegida. Si cualquier paso falla (por ejemplo,
    // una ruta nueva que no está en el baseline), se cae al fallback por ruta.
    const reset = await git(["reset", "-q", ref, "--", ...protectedPaths]);
    if (reset.exitCode === 0) {
        const checkout = await git(["checkout", "--", ...protectedPaths]);
        if (checkout.exitCode === 0) {
            const clean = await git(["clean", "-fdxq", "--", ...protectedPaths]);
            if (clean.exitCode === 0) {
                return { ok: true, output: "" };
            }
        }
    }

    // Fallback por ruta: alguna no existía en el baseline (o el pathspec es nuevo).
    for (const protectedPath of protectedPaths) {
        // 1. Índice = baseline para esas rutas. Los archivos que el agente commiteó y no
        //    existían en el baseline salen del índice (quedan como untracked).
        const pathReset = await git(["reset", "-q", ref, "--", protectedPath]);
        if (pathReset.exitCode !== 0) {
            const output = formatProcessOutput(pathReset);
            if (!notMatched.test(output)) {
                return { ok: false, output };
            }
            const rm = await git(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", protectedPath]);
            if (rm.exitCode !== 0) {
                return { ok: false, output: formatProcessOutput(rm) || "git rm --cached failed" };
            }
        }

        // 2. Worktree = índice: recrea archivos borrados y revierte modificaciones.
        const checkout = await git(["checkout", "--", protectedPath]);
        if (checkout.exitCode !== 0) {
            const output = formatProcessOutput(checkout);
            if (!notMatched.test(output)) {
                return { ok: false, output };
            }
        }

        // 3. Elimina archivos nuevos (o ignorados) dentro de la ruta protegida.
        const clean = await git(["clean", "-fdxq", "--", protectedPath]);
        if (clean.exitCode !== 0) {
            return { ok: false, output: formatProcessOutput(clean) || "git clean failed" };
        }
    }
    return { ok: true, output: "" };
}

function pathFromPatchChunk(chunk: string): string | null {
    const lines = chunk.split(/\r?\n/);
    for (const line of lines) {
        if (line.startsWith("+++ b/")) {
            return line.slice("+++ b/".length);
        }
        if (line.startsWith("--- a/")) {
            return line.slice("--- a/".length);
        }
    }
    for (const line of lines) {
        const added = /^Binary files \/dev\/null and b\/(.+) differ$/.exec(line);
        if (added) {
            return added[1];
        }
        const deleted = /^Binary files a\/(.+) and \/dev\/null differ$/.exec(line);
        if (deleted) {
            return deleted[1];
        }
        const changed = /^Binary files a\/(.+) and b\/(.+) differ$/.exec(line);
        if (changed) {
            return changed[2];
        }
    }
    return null;
}

function truncatePatch(
    chunk: string,
    maxBytes: number,
    maxLines: number,
): { text: string; truncated: boolean } {
    const normalized = chunk.replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    const kept: string[] = [];
    let usedBytes = 0;
    let cutAt = -1;
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const lineBytes = Buffer.byteLength(line, "utf8") + (index > 0 ? 1 : 0);
        if (kept.length >= maxLines || usedBytes + lineBytes > maxBytes) {
            cutAt = index;
            break;
        }
        kept.push(line);
        usedBytes += lineBytes;
    }
    if (cutAt === -1) {
        return {
            text: normalized.endsWith("\n") ? normalized : `${normalized}\n`,
            truncated: false,
        };
    }
    const omitted = lines.slice(cutAt);
    const omittedBytes = omitted.reduce(
        (sum, line) => sum + Buffer.byteLength(line, "utf8") + 1,
        0,
    );
    const note = `... [diff truncated: ${omitted.length} more line${
        omitted.length === 1 ? "" : "s"
    }, ${omittedBytes} more bytes]`;
    return {
        text: [...kept, note].join("\n") + "\n",
        truncated: true,
    };
}

export async function getDiffStats(
    dir: string,
    baselineSha: string | null = null,
    options: DiffStatsOptions = {},
): Promise<DiffStats | null> {
    if (!existsSync(path.join(dir, ".git"))) {
        return null;
    }
    const add = await runFile("git", ["add", "-A"], { cwd: dir, timeoutMs: 60_000 });
    if (add.exitCode !== 0) {
        return null;
    }
    const args = ["diff", "--cached"];
    if (options.patch) {
        args.push(
            "--numstat",
            "--patch",
            "--no-color",
            "--no-ext-diff",
            "--no-renames",
            "--src-prefix=a/",
            "--dst-prefix=b/",
        );
    } else {
        args.push("--numstat", "--no-renames");
    }
    args.push(baselineSha ?? "HEAD");
    const diff = await runFile("git", args, {
        cwd: dir,
        timeoutMs: 60_000,
        maxBuffer: options.patch ? PATCH_MAX_BUFFER : undefined,
    });
    if (diff.exitCode !== 0) {
        return null;
    }

    let statText = diff.stdout;
    let patchText = "";
    if (options.patch) {
        const patchStart = diff.stdout.search(/^diff --git /m);
        if (patchStart >= 0) {
            statText = diff.stdout.slice(0, patchStart);
            patchText = diff.stdout.slice(patchStart);
        }
    }

    const files: DiffFileStat[] = [];
    for (const line of statText.split(/\r?\n/)) {
        if (!line.trim()) {
            continue;
        }
        const parts = line.split("\t");
        if (parts.length < 3) {
            continue;
        }
        const [insertionsRaw, deletionsRaw, ...rest] = parts;
        const binary = insertionsRaw === "-" || deletionsRaw === "-";
        files.push({
            path: rest.join("\t"),
            insertions: binary ? 0 : Number(insertionsRaw) || 0,
            deletions: binary ? 0 : Number(deletionsRaw) || 0,
            binary,
        });
    }

    if (options.patch && patchText && files.length > 0) {
        const maxBytes = options.maxPatchBytes ?? DEFAULT_MAX_PATCH_BYTES;
        const maxLines = options.maxPatchLines ?? DEFAULT_MAX_PATCH_LINES;
        const chunks = patchText.split(/(?=^diff --git )/m).filter((chunk) => chunk.length > 0);
        let nextFallback = 0;
        for (const chunk of chunks) {
            const chunkPath = pathFromPatchChunk(chunk);
            let target = chunkPath
                ? files.find((file) => file.path === chunkPath && file.patch === undefined)
                : undefined;
            if (!target) {
                while (nextFallback < files.length && files[nextFallback].patch !== undefined) {
                    nextFallback += 1;
                }
                target = files[nextFallback];
            }
            if (!target) {
                continue;
            }
            const truncated = truncatePatch(chunk, maxBytes, maxLines);
            target.patch = truncated.text;
            if (truncated.truncated) {
                target.patchTruncated = true;
            }
        }
    }

    return {
        filesChanged: files.length,
        insertions: files.reduce((sum, file) => sum + file.insertions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        files,
    };
}
