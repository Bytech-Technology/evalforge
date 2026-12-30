import { describe, expect, it } from "vitest";
import {
    DEFAULT_QUOTA_PATTERN,
    quotaPolicySchema,
} from "../src/config/schema.js";
import {
    compileQuotaPattern,
    findQuotaMatch,
    quotaOutputText,
    runQuotaProbe,
} from "../src/core/quota.js";
import { makeOutcome } from "./factories.js";
import { tempDir } from "./helpers.js";

const defaultPolicy = quotaPolicySchema.parse({});

describe("quota policy schema", () => {
    it("applies safe defaults: stop mode, case-insensitive pattern, 60s cooldown", () => {
        expect(defaultPolicy).toEqual({
            pattern: DEFAULT_QUOTA_PATTERN,
            flags: "i",
            mode: "stop",
            cooldownSec: 60,
        });
        expect(defaultPolicy.probe).toBeUndefined();
        expect(defaultPolicy.maxWaitSec).toBeUndefined();
    });

    it("fills probe defaults and bounds", () => {
        const parsed = quotaPolicySchema.parse({
            mode: "wait",
            probe: { command: "node" },
        });
        expect(parsed.probe).toEqual({ command: "node", args: [], timeoutSec: 60 });
        expect(
            quotaPolicySchema.safeParse({ probe: { command: "node", timeoutSec: 0 } }).success,
        ).toBe(false);
        expect(quotaPolicySchema.safeParse({ probe: { command: "" } }).success).toBe(false);
        expect(quotaPolicySchema.safeParse({ maxWaitSec: 0 }).success).toBe(false);
        expect(quotaPolicySchema.safeParse({ cooldownSec: -1 }).success).toBe(false);
    });

    it("rejects invalid regexes, flags and modes", () => {
        expect(quotaPolicySchema.safeParse({ pattern: "(" }).success).toBe(false);
        expect(quotaPolicySchema.safeParse({ pattern: "" }).success).toBe(false);
        expect(quotaPolicySchema.safeParse({ flags: "zzz" }).success).toBe(false);
        expect(quotaPolicySchema.safeParse({ mode: "pause" }).success).toBe(false);
    });

    it("prevents a zero-cooldown wait loop without probe or maxWaitSec", () => {
        expect(quotaPolicySchema.safeParse({ mode: "wait", cooldownSec: 0 }).success).toBe(false);
        expect(
            quotaPolicySchema.safeParse({
                mode: "wait",
                cooldownSec: 0,
                probe: { command: "node" },
            }).success,
        ).toBe(true);
        expect(
            quotaPolicySchema.safeParse({ mode: "wait", cooldownSec: 0, maxWaitSec: 5 }).success,
        ).toBe(true);
        expect(
            quotaPolicySchema.safeParse({ mode: "wait", cooldownSec: 0.01 }).success,
        ).toBe(true);
        expect(quotaPolicySchema.safeParse({ mode: "stop", cooldownSec: 0 }).success).toBe(true);
    });
});

describe("findQuotaMatch", () => {
    it("ignores outcomes when there is no policy, not an error, or text does not match", () => {
        expect(
            findQuotaMatch(undefined, makeOutcome({ status: "error", error: "quota exceeded" })),
        ).toBeNull();
        expect(
            findQuotaMatch(defaultPolicy, makeOutcome({ status: "completed", transcript: "quota" })),
        ).toBeNull();
        expect(
            findQuotaMatch(defaultPolicy, makeOutcome({ status: "timeout", error: "quota" })),
        ).toBeNull();
        expect(
            findQuotaMatch(defaultPolicy, makeOutcome({ status: "error", error: "boom", transcript: "" })),
        ).toBeNull();
    });

    it("matches error, outputTail and transcript, and returns a collapsed context excerpt", () => {
        const outcome = makeOutcome({
            status: "error",
            error: "Command exited with code 1\nOutput tail:\nError: Free usage limit reached  retry  later",
            outputTail: "Error: Free usage limit reached  retry  later",
            transcript: "starting work",
        });
        const match = findQuotaMatch(defaultPolicy, outcome);
        expect(match).not.toBeNull();
        expect(match!.matched).toBe("Free usage limit");
        expect(match!.context).toContain("Free usage limit reached retry later");
        expect(match!.context).not.toMatch(/\s{2,}/);
    });

    it("recognizes common rate-limit and quota spellings", () => {
        for (const text of [
            "Free usage limit reached",
            "FreeUsageLimitError: provider.free-limit",
            "Rate limit exceeded, try again later",
            "HTTP 429 Too Many Requests",
            "quota exhausted for today",
        ]) {
            const match = findQuotaMatch(
                defaultPolicy,
                makeOutcome({ status: "error", error: text }),
            );
            expect(match, text).not.toBeNull();
        }
        // Custom flags: without `i`, matching is case-sensitive.
        const sensitive = quotaPolicySchema.parse({ pattern: "QUOTA_EXCEEDED", flags: "" });
        expect(
            findQuotaMatch(
                sensitive,
                makeOutcome({ status: "error", error: "quota_exceeded" }),
            ),
        ).toBeNull();
        expect(
            findQuotaMatch(
                sensitive,
                makeOutcome({ status: "error", error: "QUOTA_EXCEEDED" }),
            )?.matched,
        ).toBe("QUOTA_EXCEEDED");
    });

    it("ignores zero-length regex matches", () => {
        const custom = quotaPolicySchema.parse({ pattern: "x*", flags: "i" });
        expect(
            findQuotaMatch(custom, makeOutcome({ status: "error", error: "nothing here" })),
        ).toBeNull();
        expect(compileQuotaPattern(custom).flags).toContain("i");
    });

    it("joins outputTail, error and transcript for detection", () => {
        expect(quotaOutputText({ outputTail: "tail", error: "err", transcript: "full" })).toBe(
            "tail\nerr\nfull",
        );
        expect(quotaOutputText({ transcript: "" })).toBe("");
    });
});

describe("runQuotaProbe", () => {
    it("treats exit code 0 as recovered, non-zero as still limited and timeout as not recovered", async () => {
        const cwd = await tempDir();
        const ok = await runQuotaProbe(
            { command: process.execPath, args: ["-e", "process.exit(0)"], timeoutSec: 10 },
            cwd,
        );
        expect(ok).toMatchObject({ ok: true, timedOut: false, exitCode: 0 });

        const fail = await runQuotaProbe(
            {
                command: process.execPath,
                args: ["-e", "console.error('still limited'); process.exit(1)"],
                timeoutSec: 10,
            },
            cwd,
        );
        expect(fail.ok).toBe(false);
        expect(fail.exitCode).toBe(1);
        expect(fail.output).toContain("still limited");

        const slow = await runQuotaProbe(
            {
                command: process.execPath,
                args: ["-e", "setTimeout(() => {}, 5000)"],
                timeoutSec: 0.2,
            },
            cwd,
        );
        expect(slow.ok).toBe(false);
        expect(slow.timedOut).toBe(true);
    });
});
