#!/usr/bin/env node
/**
 * Smoke test for the packed npm tarball (P2-D).
 *
 * Builds the package, packs it into a throwaway directory, checks the tarball
 * contents, installs it in a clean consumer project and exercises the CLI and the
 * programmatic API there. Only the consumer install touches the registry (to fetch
 * the package's runtime dependencies); everything else runs offline.
 *
 * Usage: npm run smoke:pack
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RunResult } from "../src/core/types.js";
import { formatProcessOutput, runFile, type ProcessResult } from "../src/utils/process.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STEP_TIMEOUT_MS = 180_000;
const MAX_BUFFER = 16 * 1024 * 1024;

/** Files the published package must contain. */
const REQUIRED_FILES = [
    "package.json",
    "README.md",
    "README.es.md",
    "CHANGELOG.md",
    "LICENSE",
    "dist/cli.js",
    "dist/index.js",
    "dist/index.d.ts",
    "docs/adapters.md",
    "docs/comparing-runs.md",
    "docs/performance.md",
    "docs/security.md",
    "docs/writing-tasks.md",
];

/** Paths that only exist in the development checkout and must never be published. */
const FORBIDDEN_PATHS: Array<[RegExp, string]> = [
    [/^src\//, "TypeScript sources are not needed at runtime"],
    [/^tests\//, "the test suite is not part of the package"],
    [/^scripts\//, "development scripts are not part of the package"],
    [/^\.github\//, "CI configuration is not part of the package"],
    [/^\.evalforge\//, "saved runs are local state"],
    [/^coverage\//, "coverage output is local state"],
    [/^node_modules\//, "dependencies are installed by npm"],
    [/^docs\/backlog\.md$/, "the internal roadmap is not published"],
    [/\.tgz$/, "packed tarballs are build artifacts"],
    [/\.log$/, "log files are local state"],
];

interface PackedFile {
    path: string;
}

interface PackInfo {
    name: string;
    version: string;
    filename: string;
    files: PackedFile[];
}

interface ComparisonInfo {
    suiteCompatibility: string;
    benchmarkChanged: boolean;
}

const PROGRAMMATIC_CHECK = `import { readFileSync } from "node:fs";
import { compareRuns, getVersion, renderReport } from "evalforge-cli";

const [runPath, expectedVersion] = process.argv.slice(2);
const run = JSON.parse(readFileSync(runPath, "utf8"));
const self = compareRuns(run, run);
if (self.regressions.length !== 0 || self.deltaPassRate !== 0) {
    throw new Error("self-comparison should be neutral");
}
if (!renderReport(run).startsWith("<!doctype html>")) {
    throw new Error("renderReport did not return an HTML document");
}
const version = getVersion();
if (version !== expectedVersion) {
    throw new Error("getVersion() = " + version + ", expected " + expectedVersion);
}
console.log("programmatic API OK " + version);
`;

function fail(message: string): never {
    throw new Error(message);
}

function assert(condition: unknown, message: string): asserts condition {
    if (!condition) {
        fail(message);
    }
}

/**
 * npm exports its configuration as `npm_config_*` variables to lifecycle scripts.
 * Inherited values (for example `npm_config_dry_run` from `npm publish --dry-run`)
 * would change the behaviour of the nested pack/install calls, so they are removed:
 * process.ts merges `env` over `process.env`, and spawn drops keys set to undefined.
 */
function strippedNpmEnv(): NodeJS.ProcessEnv {
    const overrides: NodeJS.ProcessEnv = {};
    for (const key of Object.keys(process.env)) {
        if (key.toLowerCase().startsWith("npm_config_")) {
            overrides[key] = undefined;
        }
    }
    return overrides;
}

const CHILD_ENV = strippedNpmEnv();

async function run(command: string, args: string[], cwd: string): Promise<ProcessResult> {
    const label = [command, ...args].join(" ");
    const result = await runFile(command, args, {
        cwd,
        timeoutMs: STEP_TIMEOUT_MS,
        env: CHILD_ENV,
        maxBuffer: MAX_BUFFER,
    });
    if (result.timedOut) {
        fail(`${label} timed out after ${STEP_TIMEOUT_MS / 1000}s in ${cwd}\n${formatProcessOutput(result)}`);
    }
    if (result.exitCode !== 0) {
        fail(`${label} exited with code ${result.exitCode} in ${cwd}\n${formatProcessOutput(result)}`);
    }
    return result;
}

function passRate(run: RunResult, agent: string): number | undefined {
    return run.summary.agents.find((item) => item.agent === agent)?.passRate;
}

function assertRunShape(label: string, run: RunResult): void {
    assert(run.schemaVersion === 3, `${label} run has schemaVersion ${run.schemaVersion}, expected 3`);
    assert(run.id, `${label} run has no id`);
    const manifest = run.manifest;
    assert(manifest, `${label} run has no manifest`);
    assert(
        /^[0-9a-f]{64}$/.test(manifest.configHash),
        `${label} run has an invalid configHash: ${manifest.configHash}`,
    );
    assert(
        typeof manifest.suiteFingerprint === "string" && /^[0-9a-f]{64}$/.test(manifest.suiteFingerprint),
        `${label} run has an invalid suiteFingerprint: ${String(manifest.suiteFingerprint)}`,
    );
    assert(
        typeof manifest.environmentFingerprint === "string" &&
            /^[0-9a-f]{64}$/.test(manifest.environmentFingerprint),
        `${label} run has an invalid environmentFingerprint: ${String(manifest.environmentFingerprint)}`,
    );
    assert(manifest.agentFingerprints?.oracle, `${label} run has no oracle agent fingerprint`);
}

async function main(): Promise<void> {
    const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8")) as {
        name: string;
        version: string;
    };
    console.log(`smoke:pack ${pkg.name}@${pkg.version}`);

    const workDir = await mkdtemp(path.join(os.tmpdir(), "evalforge-smoke-"));
    try {
        const packDir = path.join(workDir, "pack");
        await mkdir(packDir);

        console.log("- build");
        await run("npm", ["run", "build"], ROOT);

        // --ignore-scripts keeps the JSON output free of the prepack banner; the build
        // above is the same step prepack would run.
        console.log("- pack");
        const packed = JSON.parse(
            (
                await run(
                    "npm",
                    ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir],
                    ROOT,
                )
            ).stdout,
        ) as PackInfo[];
        const info = packed[0];
        assert(info, "npm pack did not return package metadata");
        assert(
            info.name === pkg.name && info.version === pkg.version,
            `packed ${info.name}@${info.version}, expected ${pkg.name}@${pkg.version}`,
        );

        console.log(`- inspect ${info.filename} (${info.files.length} files)`);
        const published = new Set(info.files.map((file) => file.path));
        for (const required of REQUIRED_FILES) {
            assert(published.has(required), `tarball is missing ${required}`);
        }
        for (const file of published) {
            for (const [pattern, reason] of FORBIDDEN_PATHS) {
                if (pattern.test(file)) {
                    fail(`tarball must not contain ${file} (${reason})`);
                }
            }
        }
        for (const entry of await readdir(path.join(ROOT, "src"), { recursive: true })) {
            const relative = entry.split(path.sep).join("/");
            if (!relative.endsWith(".ts")) {
                continue;
            }
            const base = relative.slice(0, -".ts".length);
            for (const artifact of [`dist/${base}.js`, `dist/${base}.d.ts`]) {
                assert(
                    published.has(artifact),
                    `tarball is missing ${artifact} (built from src/${relative})`,
                );
            }
        }

        const consumerDir = path.join(workDir, "consumer");
        await mkdir(consumerDir);
        await writeFile(
            path.join(consumerDir, "package.json"),
            `${JSON.stringify(
                { name: "evalforge-smoke-consumer", version: "0.0.0", private: true, type: "module" },
                null,
                2,
            )}\n`,
        );

        console.log("- install the tarball in a clean consumer project");
        await run(
            "npm",
            [
                "install",
                path.join(packDir, info.filename),
                "--no-audit",
                "--no-fund",
                "--prefer-offline",
                "--loglevel=error",
            ],
            consumerDir,
        );

        const bin = path.join(
            consumerDir,
            "node_modules",
            ".bin",
            process.platform === "win32" ? "evalforge.cmd" : "evalforge",
        );
        assert(existsSync(bin), `installed package has no CLI bin at ${bin}`);
        const evalforge = (args: string[], cwd: string): Promise<ProcessResult> => run(bin, args, cwd);

        console.log("- evalforge --version");
        const version = (await evalforge(["--version"], consumerDir)).stdout.trim();
        assert(
            version === pkg.version,
            `--version printed ${JSON.stringify(version)}, expected ${JSON.stringify(pkg.version)}`,
        );

        console.log("- evalforge init");
        await evalforge(["init", "bench"], consumerDir);
        const benchDir = path.join(consumerDir, "bench");

        console.log("- evalforge validate --verify");
        await evalforge(["validate", "--verify"], benchDir);

        console.log("- evalforge run (oracle + noop)");
        const first = JSON.parse(
            (await evalforge(["run", "-a", "oracle", "-a", "noop", "--json"], benchDir)).stdout,
        ) as RunResult;
        console.log("- evalforge run (oracle only)");
        const second = JSON.parse(
            (await evalforge(["run", "-a", "oracle", "--quiet", "--json"], benchDir)).stdout,
        ) as RunResult;

        assertRunShape("first", first);
        assertRunShape("second", second);
        assert(
            first.manifest?.agentFingerprints?.noop,
            "first run has no noop agent fingerprint",
        );
        assert(
            first.manifest?.suiteFingerprint === second.manifest?.suiteFingerprint,
            "runs of the same suite should share suiteFingerprint",
        );
        assert(
            passRate(first, "oracle") === 1,
            `oracle should pass the sample task (passRate ${String(passRate(first, "oracle"))})`,
        );
        assert(
            passRate(first, "noop") === 0,
            `noop should fail the sample task (passRate ${String(passRate(first, "noop"))})`,
        );

        console.log("- evalforge runs");
        const listed = (await evalforge(["runs"], benchDir)).stdout;
        assert(
            listed.includes(first.id) && listed.includes(second.id),
            "evalforge runs did not list the saved runs",
        );

        console.log("- evalforge compare");
        const comparison = JSON.parse(
            (await evalforge(["compare", first.id, second.id, "--json"], benchDir)).stdout,
        ) as ComparisonInfo;
        assert(
            comparison.suiteCompatibility === "match",
            `compare reported suiteCompatibility ${comparison.suiteCompatibility}, expected "match"`,
        );
        assert(
            comparison.benchmarkChanged === false,
            "compare reported a changed benchmark for the same suite",
        );

        console.log("- evalforge report");
        await evalforge(["report", second.id], benchDir);
        const reportPath = path.join(benchDir, ".evalforge", "runs", second.id, "report.html");
        const html = await readFile(reportPath, "utf8");
        assert(html.startsWith("<!doctype html>"), "report does not start with <!doctype html>");
        assert(html.includes('id="evalforge-run"'), "report is missing the run data island");
        assert(!/<script[^>]*\ssrc=/i.test(html), "report loads an external script");
        assert(!/<link[^>]*\shref=/i.test(html), "report loads an external stylesheet");

        console.log("- programmatic API from the consumer");
        const checkPath = path.join(consumerDir, "check.mjs");
        await writeFile(checkPath, PROGRAMMATIC_CHECK);
        const runPath = path.join(benchDir, ".evalforge", "runs", second.id, "run.json");
        await run(process.execPath, [checkPath, runPath, pkg.version], consumerDir);

        console.log(`smoke:pack OK - ${info.filename} (${info.files.length} files)`);
    } finally {
        await rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
            () => {
                console.warn(`warning: could not remove ${workDir}`);
            },
        );
    }
}

main().catch((error: unknown) => {
    console.error(`\nsmoke:pack FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
});
