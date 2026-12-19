import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["tests/**/*.test.ts"],
        setupFiles: ["tests/setup.ts"],
        testTimeout: 60_000,
        hookTimeout: 60_000,
        coverage: {
            provider: "v8",
            reporter: ["text-summary", "text"],
            include: ["src/**/*.ts"],
            // cli.ts runs in spawned child processes (exercised end-to-end by the CLI
            // suite, but not instrumented by the parent's V8 coverage collector).
            exclude: ["src/cli.ts"],
            thresholds: {
                statements: 88,
                branches: 74,
                functions: 90,
                lines: 88,
            },
        },
    },
});
