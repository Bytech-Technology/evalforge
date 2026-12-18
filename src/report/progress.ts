import type { TrialPhase } from "../core/types.js";

export interface ProgressWriter {
    write(chunk: string): unknown;
    isTTY?: boolean;
    columns?: number;
}

export interface ProgressOptions {
    stream?: ProgressWriter;
    quiet?: boolean;
    now?: () => number;
}

export interface RunningTrial {
    key: string;
    agent: string;
    taskId: string;
    trial: number;
    phase: TrialPhase;
    phaseStartedAtMs: number;
    startedAtMs: number;
}

export function trialKey(agent: string, taskId: string, trial: number): string {
    return `${agent}__${taskId}__t${trial}`;
}

/** Reloj compacto mm:ss (o h:mm:ss) para el progreso en vivo. */
export function formatClock(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) {
        return "00:00";
    }
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const mm = String(minutes).padStart(2, "0");
    const ss = String(seconds).padStart(2, "0");
    return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

const PHASE_LABEL: Record<TrialPhase, string> = {
    sandbox: "sandbox",
    setup: "setup",
    agent: "agent",
    protect: "protect",
    checks: "checks",
    diff: "diff",
};

/** Línea única con todos los trials en curso; se recorta al ancho de la terminal. */
export function formatProgressLine(
    running: RunningTrial[],
    nowMs: number,
    width = 100,
): string {
    if (running.length === 0) {
        return "";
    }
    const maxWidth = Math.max(20, width - 1);
    const parts = running.map((item) => {
        const elapsed = nowMs - item.phaseStartedAtMs;
        return `${item.agent} · ${item.taskId} t${item.trial} · ${PHASE_LABEL[item.phase]} ${formatClock(elapsed)}`;
    });
    const line = `${running.length} running · ${parts.join("  |  ")}`;
    if (line.length <= maxWidth) {
        return line;
    }
    return `${line.slice(0, Math.max(0, maxWidth - 3))}...`;
}

/**
 * Renderiza el progreso de los trials en una sola línea que se redibuja en TTY.
 * En pipes/CI escribe una línea START por trial y no usa códigos ANSI.
 */
export class ProgressRenderer {
    private readonly stream: ProgressWriter;
    private readonly quiet: boolean;
    private readonly now: () => number;
    private readonly running = new Map<string, RunningTrial>();
    private timer: NodeJS.Timeout | null = null;
    private lineVisible = false;

    constructor(options: ProgressOptions = {}) {
        this.stream = options.stream ?? process.stdout;
        this.quiet = options.quiet ?? false;
        this.now = options.now ?? (() => Date.now());
    }

    private get isTty(): boolean {
        return Boolean(this.stream.isTTY);
    }

    start(info: { agent: string; taskId: string; trial: number }): void {
        if (this.quiet) {
            return;
        }
        const now = this.now();
        const key = trialKey(info.agent, info.taskId, info.trial);
        this.running.set(key, {
            key,
            ...info,
            phase: "sandbox",
            phaseStartedAtMs: now,
            startedAtMs: now,
        });
        if (!this.isTty) {
            this.stream.write(`START ${info.agent} · ${info.taskId} t${info.trial}\n`);
            return;
        }
        this.ensureTimer();
        this.render();
    }

    phase(key: string, phase: TrialPhase, phaseStartedAtMs: number): void {
        if (this.quiet || !this.isTty) {
            return;
        }
        const item = this.running.get(key);
        if (!item) {
            return;
        }
        item.phase = phase;
        item.phaseStartedAtMs = Number.isFinite(phaseStartedAtMs) ? phaseStartedAtMs : this.now();
        this.render();
    }

    done(key: string): void {
        if (this.quiet) {
            return;
        }
        this.running.delete(key);
        if (!this.isTty) {
            return;
        }
        if (this.running.size === 0) {
            this.stopTimer();
        }
        this.clearLine();
    }

    stop(): void {
        this.stopTimer();
        if (this.isTty) {
            this.clearLine();
        }
        this.running.clear();
    }

    private ensureTimer(): void {
        if (this.timer) {
            return;
        }
        this.timer = setInterval(() => this.render(), 500);
        this.timer.unref?.();
    }

    private stopTimer(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    private clearLine(): void {
        if (!this.lineVisible) {
            return;
        }
        this.stream.write("\r\x1b[2K");
        this.lineVisible = false;
    }

    private render(): void {
        if (this.quiet || !this.isTty) {
            return;
        }
        const line = formatProgressLine(
            [...this.running.values()],
            this.now(),
            this.stream.columns ?? 100,
        );
        if (!line) {
            this.clearLine();
            return;
        }
        this.stream.write(`\r\x1b[2K${line}`);
        this.lineVisible = true;
    }
}
