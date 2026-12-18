import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createSandbox, getDiffStats, restoreBaselinePaths } from "../src/core/sandbox.js";

function round(value: number, digits = 1): string {
    const factor = 10 ** digits;
    return String(Math.round(value * factor) / factor);
}

function percentile(values: number[], p: number): number {
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index] ?? 0;
}

function report(label: string, times: number[]): void {
    const sorted = [...times].sort((a, b) => a - b);
    const median = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const min = sorted[0] ?? 0;
    const max = sorted[sorted.length - 1] ?? 0;
    console.log(
        `${label.padEnd(42)} n=${String(times.length).padStart(2)}  median=${round(median).padStart(7)}ms  p95=${round(p95).padStart(7)}ms  min=${round(min).padStart(7)}ms  max=${round(max).padStart(7)}ms`,
    );
}

async function makeSyntheticRepo(): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), "evalforge-bench-repo-"));
    for (let dir = 0; dir < 20; dir++) {
        const target = path.join(root, "src", `module-${dir}`);
        await mkdir(target, { recursive: true });
        for (let file = 0; file < 20; file++) {
            await writeFile(
                path.join(target, `file-${file}.js`),
                `export const value = ${dir * 100 + file};\n`,
                "utf8",
            );
        }
    }
    await mkdir(path.join(root, "test"), { recursive: true });
    await mkdir(path.join(root, "docs"), { recursive: true });
    await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
    await mkdir(path.join(root, ".evalforge", "runs"), { recursive: true });
    await writeFile(path.join(root, "test", "app.test.js"), "// original test\n", "utf8");
    await writeFile(path.join(root, "docs", "guide.md"), "# Guide\n", "utf8");
    await writeFile(path.join(root, "README.md"), "# Synthetic repo\n", "utf8");
    await writeFile(path.join(root, "node_modules", "pkg", "index.js"), "module.exports = 1;\n", "utf8");
    await writeFile(path.join(root, ".env"), "SECRET=bench\n", "utf8");
    await writeFile(path.join(root, ".evalforge", "runs", "old.json"), "{}\n", "utf8");
    return root;
}

async function main(): Promise<void> {
    const repo = await makeSyntheticRepo();
    try {
        console.log("EvalForge sandbox benchmark (no setup commands; synthetic repo with ~405 files)");
        console.log("");

        const sandboxTimes: number[] = [];
        for (let run = 0; run < 5; run++) {
            const started = performance.now();
            const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
            sandboxTimes.push(performance.now() - started);
            await sandbox.cleanup();
        }
        report("createSandbox (copy + git baseline)", sandboxTimes);

        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
        try {
            const restoreTimes: number[] = [];
            for (let run = 0; run < 20; run++) {
                await writeFile(path.join(sandbox.dir, "test", "app.test.js"), `// hack ${run}\n`, "utf8");
                await writeFile(path.join(sandbox.dir, "docs", "guide.md"), `# hacked ${run}\n`, "utf8");
                await writeFile(path.join(sandbox.dir, "test", `extra-${run}.test.js`), "// new\n", "utf8");
                const started = performance.now();
                const restored = await restoreBaselinePaths(sandbox.dir, sandbox.baselineSha, [
                    "test",
                    "docs",
                ]);
                restoreTimes.push(performance.now() - started);
                if (!restored.ok) {
                    throw new Error(`restore failed: ${restored.output}`);
                }
            }
            report("restoreBaselinePaths (2 existing paths)", restoreTimes);

            const diffTimes: number[] = [];
            for (let run = 0; run < 20; run++) {
                await writeFile(path.join(sandbox.dir, "src", "module-0", "file-0.js"), `export const value = ${1000 + run};\n`, "utf8");
                const started = performance.now();
                const diff = await getDiffStats(sandbox.dir, sandbox.baselineSha);
                diffTimes.push(performance.now() - started);
                if (!diff || diff.filesChanged === 0) {
                    throw new Error("diff failed");
                }
            }
            report("getDiffStats (1 modified file)", diffTimes);
        } finally {
            await sandbox.cleanup();
        }
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
}

await main();
