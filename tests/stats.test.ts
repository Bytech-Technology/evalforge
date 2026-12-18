import { describe, expect, it } from "vitest";
import { computePassAtK, passAtK, summarizeResults } from "../src/core/stats.js";
import { makeOutcome, makeTrial } from "./factories.js";

describe("pass@k", () => {
    it("computes the unbiased estimator 1 - C(n-c, k) / C(n, k)", () => {
        expect(passAtK(1, 1, 1)).toBe(1);
        expect(passAtK(1, 0, 1)).toBe(0);
        expect(passAtK(3, 2, 1)).toBeCloseTo(2 / 3, 10);
        expect(passAtK(3, 2, 2)).toBe(1);
        expect(passAtK(3, 1, 2)).toBeCloseTo(2 / 3, 10);
        expect(passAtK(3, 0, 2)).toBe(0);
        expect(passAtK(10, 3, 3)).toBeCloseTo(1 - (7 * 6 * 5) / (10 * 9 * 8), 10);
        // k fuera de rango no aporta información.
        expect(passAtK(2, 2, 3)).toBe(0);
        expect(passAtK(3, 1, 0)).toBe(0);
    });

    it("averages pass@k across tasks and exposes it in the summary", () => {
        const results = [
            makeTrial({ agent: "oracle", taskId: "a", trial: 1, passed: true }),
            makeTrial({ agent: "oracle", taskId: "a", trial: 2, passed: true }),
            makeTrial({ agent: "oracle", taskId: "a", trial: 3, passed: false }),
            makeTrial({ agent: "oracle", taskId: "b", trial: 1, passed: false }),
            makeTrial({ agent: "oracle", taskId: "b", trial: 2, passed: false }),
            makeTrial({ agent: "oracle", taskId: "b", trial: 3, passed: false }),
        ];
        expect(computePassAtK(results)).toEqual([0.3333, 0.5, 0.5]);

        const summary = summarizeResults(results, 100);
        expect(summary.agents[0].passAtK).toEqual([0.3333, 0.5, 0.5]);
        // pass@1 coincide con el pass rate global.
        expect(summary.agents[0].passAtK[0]).toBe(summary.agents[0].passRate);
    });

    it("handles uneven trial counts per task", () => {
        const results = [
            makeTrial({ agent: "a", taskId: "x", trial: 1, passed: true }),
            makeTrial({ agent: "a", taskId: "x", trial: 2, passed: true }),
            makeTrial({ agent: "a", taskId: "y", trial: 1, passed: false }),
        ];
        // pass@1: (1 + 0) / 2 = 0.5 ; pass@2: solo la tarea x tiene 2 trials -> 1
        expect(computePassAtK(results)).toEqual([0.5, 1]);
    });
});

describe("summarizeResults", () => {
    it("computes pass rates, averages, tokens and cost per agent", () => {
        const results = [
            makeTrial({
                agent: "oracle",
                taskId: "a",
                passed: true,
                durationMs: 1000,
                agentOutcome: makeOutcome({
                    tokens: { inputTokens: 1500, outputTokens: 500 },
                    costUsd: 0.01,
                }),
            }),
            makeTrial({
                agent: "oracle",
                taskId: "b",
                trial: 2,
                passed: true,
                durationMs: 3000,
                agentOutcome: makeOutcome({
                    tokens: { inputTokens: 2500, outputTokens: 500 },
                    costUsd: 0.02,
                }),
            }),
            makeTrial({
                agent: "noop",
                taskId: "a",
                passed: false,
                durationMs: 500,
                agentOutcome: makeOutcome(),
            }),
        ];

        const summary = summarizeResults(results, 4200);
        expect(summary.totalTrials).toBe(3);
        expect(summary.passedTrials).toBe(2);
        expect(summary.passRate).toBeCloseTo(0.6667, 4);
        expect(summary.durationMs).toBe(4200);

        const oracle = summary.agents.find((agent) => agent.agent === "oracle")!;
        expect(oracle).toMatchObject({
            trials: 2,
            passed: 2,
            passRate: 1,
            avgDurationMs: 2000,
            totalCostUsd: 0.03,
            inputTokens: 4000,
            outputTokens: 1000,
            errors: 0,
        });

        const noop = summary.agents.find((agent) => agent.agent === "noop")!;
        expect(noop).toMatchObject({
            trials: 1,
            passed: 0,
            passRate: 0,
            avgDurationMs: 500,
            totalCostUsd: 0,
            errors: 0,
        });
    });

    it("counts agent errors and harness errors, but not ordinary failed checks", () => {
        const results = [
            // Checks fallidos con agente completed: no es error del agente.
            makeTrial({ agent: "a", taskId: "x", passed: false, agentOutcome: makeOutcome() }),
            // El agente terminó con error.
            makeTrial({
                agent: "a",
                taskId: "y",
                passed: false,
                agentOutcome: makeOutcome({ status: "error", error: "boom", exitCode: 1 }),
            }),
            // El agente hizo timeout.
            makeTrial({
                agent: "a",
                taskId: "z",
                passed: false,
                agentOutcome: makeOutcome({ status: "timeout", error: "slow" }),
            }),
            // Error de harness antes de ejecutar el adaptador (sin agentOutcome).
            makeTrial({ agent: "a", taskId: "w", passed: false, error: "Setup command failed" }),
        ];

        const summary = summarizeResults(results, 100);
        expect(summary.passRate).toBe(0);
        const agent = summary.agents[0];
        expect(agent.errors).toBe(3);
        expect(agent.trials).toBe(4);
        expect(agent.passRate).toBe(0);
    });

    it("returns zeroed metrics for an empty result set", () => {
        const summary = summarizeResults([], 10);
        expect(summary).toEqual({
            totalTrials: 0,
            passedTrials: 0,
            passRate: 0,
            durationMs: 10,
            agents: [],
        });
    });

    it("rounds pass rates and costs to a stable precision", () => {
        const results = [
            makeTrial({
                agent: "a",
                taskId: "x",
                trial: 1,
                agentOutcome: makeOutcome({ costUsd: 1 / 3 }),
            }),
            makeTrial({
                agent: "a",
                taskId: "x",
                trial: 2,
                agentOutcome: makeOutcome({ costUsd: 1 / 3 }),
            }),
            makeTrial({
                agent: "a",
                taskId: "x",
                trial: 3,
                passed: false,
                agentOutcome: makeOutcome({ costUsd: 1 / 3 }),
            }),
        ];
        const summary = summarizeResults(results, 1);
        expect(summary.passRate).toBe(0.6667);
        expect(summary.agents[0].passRate).toBe(0.6667);
        expect(summary.agents[0].totalCostUsd).toBe(1);
    });
});
