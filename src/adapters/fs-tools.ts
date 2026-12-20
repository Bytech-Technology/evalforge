import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";

const IGNORED_DIRS = new Set([".git", "node_modules", ".evalforge", "dist", "coverage"]);
const PROTECTED_SEGMENTS = new Set([".git", "node_modules", ".evalforge"]);
const MAX_FILES = 500;
const MAX_READ_CHARS = 60_000;
// O_NOFOLLOW no está definido en Windows; lstat() sigue siendo la barrera principal allí.
const O_NOFOLLOW = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | O_NOFOLLOW;

export const TOOL_NAMES = new Set(["list_files", "read_file", "write_file", "delete_file"]);

export const FILE_TOOL_DEFINITIONS = [
    {
        type: "function",
        function: {
            name: "list_files",
            description:
                "List files inside the repository sandbox as relative paths. Skips .git, node_modules, .evalforge, dist and coverage.",
            parameters: {
                type: "object",
                properties: {
                    path: {
                        type: "string",
                        description: 'Directory relative to the repository root. Defaults to ".".',
                    },
                },
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "read_file",
            description: "Read a UTF-8 text file inside the repository sandbox.",
            parameters: {
                type: "object",
                properties: {
                    path: { type: "string", description: "File path relative to the repository root." },
                    startLine: { type: "integer", description: "Optional 1-based first line." },
                    endLine: { type: "integer", description: "Optional 1-based last line (inclusive)." },
                },
                required: ["path"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "write_file",
            description:
                "Create or overwrite a text file inside the repository sandbox. Always pass the complete file content, not a diff.",
            parameters: {
                type: "object",
                properties: {
                    path: { type: "string", description: "File path relative to the repository root." },
                    content: { type: "string", description: "Full new content of the file." },
                },
                required: ["path", "content"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "delete_file",
            description: "Delete a file inside the repository sandbox.",
            parameters: {
                type: "object",
                properties: {
                    path: { type: "string", description: "File path relative to the repository root." },
                },
                required: ["path"],
                additionalProperties: false,
            },
        },
    },
] as const;

export interface ToolCallResult {
    content: string;
    isError?: boolean;
}

/** Resuelve una ruta relativa dentro de la raíz; rechaza escapes con ".." o rutas absolutas. */
export function resolveInside(root: string, relative: string): string {
    if (typeof relative !== "string" || relative.length === 0 || relative.includes("\0")) {
        throw new Error("Invalid path.");
    }
    if (path.isAbsolute(relative)) {
        throw new Error(`Absolute paths are not allowed: ${relative}`);
    }
    const rootResolved = path.resolve(root);
    const target = path.resolve(rootResolved, relative);
    const rel = path.relative(rootResolved, target);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error(`Path escapes the sandbox: ${relative}`);
    }
    return target;
}

function normalizeRelative(relative: string): string {
    return relative.split(path.sep).join("/");
}

function assertWritablePath(relative: string): void {
    const parts = normalizeRelative(relative).split("/").filter((part) => part.length > 0);
    if (parts.length === 0) {
        throw new Error("A file path is required.");
    }
    for (const part of parts) {
        if (PROTECTED_SEGMENTS.has(part)) {
            throw new Error(`Writing inside "${part}" is not allowed.`);
        }
    }
}

/** Verifica que la ruta real (resolviendo symlinks) quede dentro del root del sandbox. */
async function assertRealInside(root: string, target: string, message: string): Promise<void> {
    const realRoot = await realpath(root);
    const rel = path.relative(realRoot, await realpath(target));
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error(message);
    }
}

/**
 * Valida que el destino de una escritura no sea un symlink (aunque esté colgante)
 * ni un archivo especial. lstat() no sigue el enlace, así que detecta también un
 * symlink cuyo realpath() daría ENOENT y que writeFile() seguiría creando afuera.
 */
async function assertWritableTarget(root: string, target: string, relative: string): Promise<void> {
    let info: Stats;
    try {
        info = await lstat(target);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return;
        }
        throw error;
    }
    if (info.isSymbolicLink()) {
        throw new Error(`Writing through a symbolic link is not allowed: ${normalizeRelative(relative)}`);
    }
    if (!info.isFile()) {
        throw new Error(`Target is not a regular file: ${normalizeRelative(relative)}`);
    }
    await assertRealInside(root, target, "Writing outside the sandbox is not allowed.");
}

/**
 * Valida el ancestro existente más cercano antes de crear directorios: si un
 * componente intermedio es un symlink que sale del sandbox, no se debe crear
 * nada del otro lado. Luego crea el padre y revalida su ruta real.
 */
async function ensureParentInside(root: string, target: string): Promise<void> {
    const parent = path.dirname(target);
    let probe = parent;
    for (;;) {
        try {
            await assertRealInside(root, probe, "Writing outside the sandbox is not allowed.");
            break;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || probe === path.dirname(probe)) {
                throw error;
            }
            // realpath() devuelve ENOENT también para un symlink colgante; lstat() lo distingue
            // de un componente que realmente no existe y evita crear directorios a través de él.
            let probeInfo: Stats | undefined;
            try {
                probeInfo = await lstat(probe);
            } catch (lstatError) {
                if ((lstatError as NodeJS.ErrnoException).code !== "ENOENT") {
                    throw lstatError;
                }
            }
            if (probeInfo?.isSymbolicLink()) {
                throw new Error("Writing through a symbolic link is not allowed.");
            }
            probe = path.dirname(probe);
        }
    }
    await mkdir(parent, { recursive: true });
    await assertRealInside(root, parent, "Writing outside the sandbox is not allowed.");
}

async function writeTextFile(target: string, content: string): Promise<void> {
    const handle = await open(target, WRITE_FLAGS, 0o666);
    try {
        await handle.writeFile(content, "utf8");
    } finally {
        await handle.close();
    }
}

async function listFiles(root: string, relative: string): Promise<string[]> {
    const start = resolveInside(root, relative);
    await assertRealInside(root, start, `Path escapes the sandbox: ${relative}`);
    const info = await stat(start);
    if (!info.isDirectory()) {
        return [normalizeRelative(path.relative(path.resolve(root), start))];
    }
    const out: string[] = [];
    const walk = async (dir: string, relDir: string): Promise<void> => {
        if (out.length >= MAX_FILES) {
            return;
        }
        const entries = await readdir(dir, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (out.length >= MAX_FILES) {
                break;
            }
            if (IGNORED_DIRS.has(entry.name)) {
                continue;
            }
            const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                await walk(path.join(dir, entry.name), relPath);
            } else if (entry.isFile()) {
                out.push(relPath);
            }
        }
    };
    const relStart = normalizeRelative(path.relative(path.resolve(root), start));
    await walk(start, relStart === "." ? "" : relStart);
    return out;
}

async function readTextFile(root: string, relative: string): Promise<string> {
    const target = resolveInside(root, relative);
    await assertRealInside(root, target, `Reading outside the sandbox is not allowed: ${relative}`);
    const info = await stat(target);
    if (info.isDirectory()) {
        throw new Error(`"${relative}" is a directory. Use list_files instead.`);
    }
    const content = await readFile(target, "utf8");
    if (content.length > MAX_READ_CHARS) {
        return `${content.slice(0, MAX_READ_CHARS)}\n...[file truncated at ${MAX_READ_CHARS} chars]`;
    }
    return content;
}

function readStringArg(args: Record<string, unknown>, key: string): string {
    const value = args[key];
    if (typeof value !== "string" || value.length === 0) {
        throw new Error(`Argument "${key}" must be a non-empty string.`);
    }
    return value;
}

function optionalNumberArg(args: Record<string, unknown>, key: string): number | undefined {
    const value = args[key];
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Argument "${key}" must be a number.`);
    }
    return Math.floor(value);
}

export async function executeTool(
    workdir: string,
    name: string,
    rawArgs: unknown,
): Promise<ToolCallResult> {
    try {
        const args =
            rawArgs !== null && typeof rawArgs === "object" && !Array.isArray(rawArgs)
                ? (rawArgs as Record<string, unknown>)
                : {};
        switch (name) {
            case "list_files": {
                const rel = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
                const files = await listFiles(workdir, rel);
                return { content: files.length > 0 ? files.join("\n") : "(empty directory)" };
            }
            case "read_file": {
                const rel = readStringArg(args, "path");
                const content = await readTextFile(workdir, rel);
                const startLine = optionalNumberArg(args, "startLine");
                const endLine = optionalNumberArg(args, "endLine");
                if (startLine === undefined && endLine === undefined) {
                    return { content: content || "(empty file)" };
                }
                const lines = content.split(/\r?\n/);
                const start = Math.max(1, startLine ?? 1);
                const end = Math.min(lines.length, endLine ?? lines.length);
                if (end < start) {
                    return { content: "(empty range)" };
                }
                const numbered = lines
                    .slice(start - 1, end)
                    .map((line, index) => `${start + index}: ${line}`)
                    .join("\n");
                return { content: numbered || "(empty range)" };
            }
            case "write_file": {
                const rel = readStringArg(args, "path");
                if (typeof args.content !== "string") {
                    throw new Error('Argument "content" must be a string.');
                }
                assertWritablePath(rel);
                const target = resolveInside(workdir, rel);
                await ensureParentInside(workdir, target);
                // Rechaza symlinks colgantes/internos/externos como destino final.
                await assertWritableTarget(workdir, target, rel);
                try {
                    await writeTextFile(target, args.content);
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
                        throw new Error(
                            `Writing through a symbolic link is not allowed: ${normalizeRelative(rel)}`,
                        );
                    }
                    throw error;
                }
                return { content: `Wrote ${args.content.length} chars to ${normalizeRelative(rel)}.` };
            }
            case "delete_file": {
                const rel = readStringArg(args, "path");
                assertWritablePath(rel);
                const target = resolveInside(workdir, rel);
                await ensureParentInside(workdir, target);
                await rm(target, { force: false });
                return { content: `Deleted ${normalizeRelative(rel)}.` };
            }
            default:
                return { content: `Unknown tool: ${name}`, isError: true };
        }
    } catch (error) {
        return { content: `Error: ${(error as Error).message}`, isError: true };
    }
}
