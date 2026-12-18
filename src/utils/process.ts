import { spawn, spawnSync, type spawn as nodeSpawn } from "node:child_process";
import { createRequire } from "node:module";

// cross-spawn es CJS; se carga con require para esquivar el interop de tipos ESM.
const crossSpawn = (
    createRequire(import.meta.url)("cross-spawn") as { spawn: typeof nodeSpawn }
).spawn;

export interface ProcessOptions {
    cwd: string;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    maxBuffer?: number;
}

export interface ProcessResult {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    durationMs: number;
}

const DEFAULT_MAX_BUFFER = 512 * 1024;

function appendCapped(current: string, chunk: string, cap: number): string {
    if (current.length >= cap) {
        return current;
    }
    const next = current + chunk;
    if (next.length <= cap) {
        return next;
    }
    return next.slice(0, cap) + "\n...[truncated]";
}

function killTree(pid: number | undefined): void {
    if (!pid) {
        return;
    }
    if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
        });
        return;
    }
    try {
        process.kill(-pid, "SIGKILL");
    } catch {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // El proceso ya terminó.
        }
    }
}

function spawnCaptured(
    file: string,
    args: string[],
    mode: "shell" | "file",
    options: ProcessOptions,
): Promise<ProcessResult> {
    return new Promise((resolve) => {
        const startedAt = Date.now();
        const cap = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let settled = false;
        let timer: NodeJS.Timeout | undefined;

        const spawnOptions = {
            cwd: options.cwd,
            env: { ...process.env, ...options.env },
            stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
            windowsHide: true,
            detached: process.platform !== "win32",
        };
        // cross-spawn resuelve shims .cmd/.bat de Windows (npm, opencode, claude, etc.)
        // y escapa los argumentos; spawn con shell solo se usa para comandos de shell.
        const child =
            mode === "shell"
                ? spawn(file, [], { ...spawnOptions, shell: true })
                : crossSpawn(file, args, spawnOptions);

        const settle = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
            if (settled) {
                return;
            }
            settled = true;
            if (timer) {
                clearTimeout(timer);
            }
            resolve({
                exitCode,
                signal,
                stdout,
                stderr,
                timedOut,
                durationMs: Date.now() - startedAt,
            });
        };

        if (options.timeoutMs && options.timeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                killTree(child.pid);
            }, options.timeoutMs);
        }

        child.stdout?.on("data", (chunk: Buffer) => {
            stdout = appendCapped(stdout, chunk.toString("utf8"), cap);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr = appendCapped(stderr, chunk.toString("utf8"), cap);
        });
        child.on("error", (error) => {
            stderr += (stderr ? "\n" : "") + error.message;
            settle(null, null);
        });
        child.on("close", (code, signal) => {
            settle(code, signal);
        });
    });
}

/** Ejecuta un comando de shell (cmd.exe en Windows, /bin/sh en POSIX). */
export function runShell(command: string, options: ProcessOptions): Promise<ProcessResult> {
    return spawnCaptured(command, [], "shell", options);
}

/** Ejecuta un binario con argumentos, sin pasar por el shell. */
export function runFile(file: string, args: string[], options: ProcessOptions): Promise<ProcessResult> {
    return spawnCaptured(file, args, "file", options);
}

export function formatProcessOutput(result: Pick<ProcessResult, "stdout" | "stderr">): string {
    const parts: string[] = [];
    if (result.stdout.trim()) {
        parts.push(result.stdout.trimEnd());
    }
    if (result.stderr.trim()) {
        parts.push(result.stderr.trimEnd());
    }
    return parts.join("\n");
}

export function truncateText(text: string, maxChars: number): string {
    if (text.length <= maxChars) {
        return text;
    }
    const head = Math.floor(maxChars * 0.7);
    const tailLength = Math.max(0, maxChars - head - 40);
    const omitted = text.length - head - tailLength;
    const tail = tailLength > 0 ? text.slice(-tailLength) : "";
    return `${text.slice(0, head)}\n...[${omitted} chars omitted]...\n${tail}`;
}
