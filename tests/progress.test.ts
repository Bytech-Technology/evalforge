import { describe, expect, it } from "vitest";
import {
    ProgressRenderer,
    formatClock,
    formatProgressLine,
    trialKey,
    type ProgressWriter,
    type RunningTrial,
} from "../src/report/progress.js";

class MemoryWriter implements ProgressWriter {
    chunks: string[] = [];
    isTTY?: boolean;
    columns?: number;

    constructor(options: { isTTY?: boolean; columns?: number } = {}) {
        this.isTTY = options.isTTY;
        this.columns = options.columns;
    }

    write(chunk: string): boolean {
        this.chunks.push(chunk);
        return true;
    }

    get output(): string {
        return this.chunks.join("");
    }
}

function running(overrides: Partial<RunningTrial> = {}): RunningTrial {
    return {
        key: "oracle__slugify__t1",
        agent: "oracle",
        taskId: "slugify",
        trial: 1,
        phase: "agent",
        phaseStartedAtMs: 1000,
        startedAtMs: 1000,
        ...overrides,
    };
}

describe("live progress", () => {
    it("formats compact clocks", () => {
        expect(formatClock(0)).toBe("00:00");
        expect(formatClock(-500)).toBe("00:00");
        expect(formatClock(65_000)).toBe("01:05");
        expect(formatClock(3_661_000)).toBe("1:01:01");
    });

    it("renders one line with every running trial and truncates to the width", () => {
        const line = formatProgressLine(
            [
                running(),
                running({
                    key: "noop__cleanup__t2",
                    agent: "noop",
                    taskId: "cleanup",
                    trial: 2,
                    phase: "checks",
                    phaseStartedAtMs: 66_000,
                }),
            ],
            66_000,
            120,
        );
        expect(line).toBe(
            "2 running · oracle · slugify t1 · agent 01:05  |  noop · cleanup t2 · checks 00:00",
        );

        const narrow = formatProgressLine([running()], 66_000, 40);
        expect(narrow.length).toBeLessThanOrEqual(39);
        expect(narrow.endsWith("...")).toBe(true);
    });

    it("writes one START line per trial in non-TTY streams and suppresses it with quiet", () => {
        const stream = new MemoryWriter({ isTTY: false });
        const renderer = new ProgressRenderer({ stream, now: () => 5_000 });
        const key = trialKey("oracle", "slugify", 1);

        renderer.start({ agent: "oracle", taskId: "slugify", trial: 1 });
        renderer.phase(key, "agent", 2_000);
        renderer.done(key);
        renderer.stop();

        expect(stream.output).toBe("START oracle · slugify t1\n");

        const quietStream = new MemoryWriter({ isTTY: true, columns: 80 });
        const quiet = new ProgressRenderer({ stream: quietStream, quiet: true });
        quiet.start({ agent: "oracle", taskId: "slugify", trial: 1 });
        quiet.phase(key, "agent", 2_000);
        quiet.done(key);
        quiet.stop();
        expect(quietStream.output).toBe("");
    });

    it("redraws the phase line in place on a TTY and clears it when trials finish", () => {
        let now = 1_000;
        const stream = new MemoryWriter({ isTTY: true, columns: 120 });
        const renderer = new ProgressRenderer({ stream, now: () => now });
        const key = trialKey("oracle", "slugify", 1);

        try {
            renderer.start({ agent: "oracle", taskId: "slugify", trial: 1 });
            expect(stream.output).toBe("\r\u001b[2K1 running · oracle · slugify t1 · sandbox 00:00");

            now = 3_000;
            renderer.phase(key, "agent", 3_000);
            expect(stream.output).toContain(
                "\r\u001b[2K1 running · oracle · slugify t1 · agent 00:00",
            );

            renderer.done(key);
            expect(stream.output.endsWith("\r\u001b[2K")).toBe(true);
        } finally {
            renderer.stop();
        }

        // stop() después de done() no debe volver a limpiar una línea ya limpia.
        const cleaned = stream.output;
        renderer.stop();
        expect(stream.output).toBe(cleaned);
    });
});
