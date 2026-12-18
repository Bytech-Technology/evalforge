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
}

export interface DiffStats {
    filesChanged: number;
    insertions: number;
    deletions: number;
    files: DiffFileStat[];
}

const SKIPPED_SEGMENTS = new Set([".git", ".evalforge", "node_modules"]);

/** Archivos de secretos que nunca se copian al sandbox (salvo plantillas .example/.sample/.template). */
function isSecretEnvFile(segment: string): boolean {
    if (segment === ".env") {
        return true;
    }
    if (!segment.startsWith(".env.")) {
        return false;
    }
    return !/\.(example|sample|template|dist)$/i.test(segment);
}

export async function createSandbox(options: SandboxOptions): Promise<Sandbox> {
    const repoDir = path.resolve(options.repoDir);
    if (!existsSync(repoDir)) {
        throw new Error(`Repository directory not found: ${repoDir}`);
    }

    const insideExcludes = (options.excludePaths ?? [])
        .map((item) => path.resolve(item))
        .filter((item) => item !== repoDir && item.startsWith(repoDir + path.sep));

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
                if (insideExcludes.some((ex) => resolved === ex || resolved.startsWith(ex + path.sep))) {
                    return false;
                }
                const rel = path.relative(repoDir, resolved);
                if (rel === "") {
                    return true;
                }
                return !rel
                    .split(path.sep)
                    .some((segment) => SKIPPED_SEGMENTS.has(segment) || isSecretEnvFile(segment));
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

export async function getDiffStats(dir: string, baselineSha: string | null = null): Promise<DiffStats | null> {
    if (!existsSync(path.join(dir, ".git"))) {
        return null;
    }
    const add = await runFile("git", ["add", "-A"], { cwd: dir, timeoutMs: 60_000 });
    if (add.exitCode !== 0) {
        return null;
    }
    const diff = await runFile("git", ["diff", "--cached", "--numstat", "--no-renames", baselineSha ?? "HEAD"], {
        cwd: dir,
        timeoutMs: 60_000,
    });
    if (diff.exitCode !== 0) {
        return null;
    }
    const files: DiffFileStat[] = [];
    for (const line of diff.stdout.split(/\r?\n/)) {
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
    return {
        filesChanged: files.length,
        insertions: files.reduce((sum, file) => sum + file.insertions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        files,
    };
}
