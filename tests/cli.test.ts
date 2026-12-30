import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir, writeFiles } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = path.join(ROOT, "src", "cli.ts");
const TSX_LOADER = pathToFileURL(path.join(ROOT, "node_modules", "tsx", "dist", "loader.mjs")).href;
const PACKAGE_JSON = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8")) as {
    version: string;
};

interface CliResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

function runCli(args: string[], cwd: string): Promise<CliResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", TSX_LOADER, CLI, ...args], {
            cwd,
            env: { ...process.env, NO_COLOR: "1" },
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
}

describe("evalforge CLI", () => {
    it("prints the version and help", async () => {
        const cwd = await tempDir();
        const version = await runCli(["--version"], cwd);
        expect(version.code).toBe(0);
        expect(version.stdout.trim()).toBe(PACKAGE_JSON.version);

        const help = await runCli(["--help"], cwd);
        expect(help.code).toBe(0);
        for (const command of ["init", "validate", "run", "runs", "compare", "report"]) {
            expect(help.stdout).toContain(command);
        }
    });

    it("explains what to do when there is no project in the current directory", async () => {
        const cwd = await tempDir();
        const validate = await runCli(["validate"], cwd);
        expect(validate.code).toBe(1);
        expect(validate.stderr).toContain("No evalforge.config.yaml found");
        expect(validate.stderr).toContain("evalforge init");

        const run = await runCli(["run"], cwd);
        expect(run.code).toBe(1);
        expect(run.stderr).toContain("No evalforge.config.yaml found");
    });

    it("supports the full init → validate → run → runs → report workflow", async () => {
        const cwd = await tempDir();
        const init = await runCli(["init", "bench"], cwd);
        expect(init.code).toBe(0);
        expect(init.stdout).toContain("Created EvalForge sample project");
        const projectDir = path.join(cwd, "bench");
        for (const file of [
            "evalforge.config.yaml",
            "app/src/text.js",
            "app/test/text.test.js",
            "tasks/fix-slugify.yaml",
            "tasks/fix-slugify.patch",
        ]) {
            expect(existsSync(path.join(projectDir, file))).toBe(true);
        }

        const again = await runCli(["init", "bench"], cwd);
        expect(again.code).toBe(1);
        expect(again.stderr).toContain("already exists");

        const validate = await runCli(["validate"], projectDir);
        expect(validate.code).toBe(0);
        expect(validate.stdout).toContain("Project is valid.");
        expect(validate.stdout).toContain("oracle (oracle)");
        expect(validate.stdout).toContain("noop (noop)");

        const verify = await runCli(["validate", "--verify"], projectDir);
        expect(verify.code).toBe(0);
        expect(verify.stdout).toContain("Verifying tasks");
        expect(verify.stdout).toContain("fix-slugify verified in");
        expect(verify.stdout).toContain("All 1 task verified.");
        expect(verify.stdout).toContain("Project is valid.");

        const run = await runCli(["run", "--json"], projectDir);
        expect(run.code).toBe(0);
        const parsed = JSON.parse(run.stdout) as {
            id: string;
            schemaVersion: number;
            results: Array<{ agent: string; passed: boolean }>;
            summary: { passedTrials: number; totalTrials: number };
            manifest: {
                configHash: string;
                suiteFingerprint: string;
                environmentFingerprint: string;
                agentFingerprints: Record<string, string>;
            };
        };
        expect(parsed.results).toHaveLength(2);
        expect(parsed.results.find((trial) => trial.agent === "oracle")?.passed).toBe(true);
        expect(parsed.results.find((trial) => trial.agent === "noop")?.passed).toBe(false);
        expect(parsed.summary).toMatchObject({ totalTrials: 2, passedTrials: 1 });
        expect(parsed.schemaVersion).toBe(3);
        expect(parsed.manifest.suiteFingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(parsed.manifest.environmentFingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(parsed.manifest.agentFingerprints).toEqual({
            oracle: expect.stringMatching(/^[0-9a-f]{64}$/),
            noop: expect.stringMatching(/^[0-9a-f]{64}$/),
        });

        const runDir = path.join(projectDir, ".evalforge", "runs", parsed.id);
        const savedJson = JSON.parse(await readFile(path.join(runDir, "run.json"), "utf8")) as {
            id: string;
        };
        expect(savedJson.id).toBe(parsed.id);
        const savedReport = await readFile(path.join(runDir, "report.html"), "utf8");
        expect(savedReport).toContain("EvalForge report");
        expect(savedReport).toContain(parsed.id);

        const runs = await runCli(["runs", "--json"], projectDir);
        expect(runs.code).toBe(0);
        const listed = JSON.parse(runs.stdout) as Array<{
            id: string;
            totalTrials: number;
            suiteFingerprint: string | null;
            environmentFingerprint: string | null;
            agentFingerprints: Record<string, string> | null;
        }>;
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({
            id: parsed.id,
            totalTrials: 2,
            suiteFingerprint: parsed.manifest.suiteFingerprint,
            environmentFingerprint: parsed.manifest.environmentFingerprint,
            agentFingerprints: parsed.manifest.agentFingerprints,
        });

        const runsTable = await runCli(["runs"], projectDir);
        expect(runsTable.code).toBe(0);
        expect(runsTable.stdout).toContain(parsed.id);
        expect(runsTable.stdout).toContain(parsed.manifest.suiteFingerprint.slice(0, 12));
        expect(runsTable.stdout).toContain(parsed.manifest.environmentFingerprint.slice(0, 12));
        expect(runsTable.stdout).toContain("50.0%");

        const report = await runCli(["report", "latest", "-o", "out/report.html"], projectDir);
        expect(report.code).toBe(0);
        const customReport = await readFile(path.join(projectDir, "out", "report.html"), "utf8");
        expect(customReport).toContain(parsed.id);

        // Segundo run guardado: solo oracle, para comparar contra el primero (oracle + noop).
        const secondRun = await runCli(["run", "-a", "oracle"], projectDir);
        expect(secondRun.code).toBe(0);
        const listedAfter = JSON.parse((await runCli(["runs", "--json"], projectDir)).stdout) as Array<{
            id: string;
        }>;
        expect(listedAfter).toHaveLength(2);
        const secondId = listedAfter[0].id;
        expect(secondId).not.toBe(parsed.id);

        const compare = await runCli(["compare", parsed.id, secondId], projectDir);
        expect(compare.code).toBe(0);
        expect(compare.stdout).toContain(`Compare ${parsed.id} → ${secondId}`);
        expect(compare.stdout).toContain("50.0% (1/2) → 100.0% (1/1)");
        expect(compare.stdout).toContain("+50.0 pts");
        expect(compare.stdout).toContain("No regressions detected.");

        const compareJson = await runCli(["compare", parsed.id, secondId, "--json"], projectDir);
        expect(compareJson.code).toBe(0);
        const comparison = JSON.parse(compareJson.stdout) as {
            baseId: string;
            candidateId: string;
            deltaPassRate: number;
            regressions: unknown[];
            improvements: unknown[];
        };
        expect(comparison).toMatchObject({
            baseId: parsed.id,
            candidateId: secondId,
            deltaPassRate: 0.5,
            regressions: [],
        });

        const gatePass = await runCli(["compare", parsed.id, "--fail-on-regression"], projectDir);
        expect(gatePass.code).toBe(0);

        const gateFail = await runCli(
            ["compare", secondId, parsed.id, "--fail-on-regression"],
            projectDir,
        );
        expect(gateFail.code).toBe(1);
        expect(gateFail.stderr).toContain("Regression gate failed");

        const missingCompare = await runCli(["compare", "does-not-exist"], projectDir);
        expect(missingCompare.code).toBe(1);
        expect(missingCompare.stderr).toContain('Run "does-not-exist" not found');

        // Simulate a changed benchmark: same run, different suite fingerprint and task definition.
        const secondRunJsonPath = path.join(
            projectDir,
            ".evalforge",
            "runs",
            secondId,
            "run.json",
        );
        const secondRunJson = JSON.parse(await readFile(secondRunJsonPath, "utf8")) as {
            manifest: {
                suiteFingerprint: string;
                tasks: Array<{ prompt: string }>;
            };
        };
        const originalSecondRunJson = JSON.stringify(secondRunJson);
        secondRunJson.manifest.suiteFingerprint = "a".repeat(64);
        secondRunJson.manifest.tasks[0].prompt = "A different prompt for the same task.";
        await writeFile(secondRunJsonPath, JSON.stringify(secondRunJson), "utf8");

        const incompatible = await runCli(["compare", parsed.id, secondId], projectDir);
        expect(incompatible.code).toBe(0);
        expect(incompatible.stdout).toContain("Benchmark changed:");
        expect(incompatible.stdout).toContain("Overall (not comparable)");
        expect(incompatible.stdout).toContain("Modified tasks: fix-slugify (prompt)");

        const incompatibleGate = await runCli(
            ["compare", parsed.id, secondId, "--fail-on-regression"],
            projectDir,
        );
        expect(incompatibleGate.code).toBe(1);
        expect(incompatibleGate.stderr).toContain("benchmark changed");
        expect(incompatibleGate.stderr).toContain("--allow-incompatible-suites");

        const forcedGate = await runCli(
            [
                "compare",
                parsed.id,
                secondId,
                "--fail-on-regression",
                "--allow-incompatible-suites",
            ],
            projectDir,
        );
        expect(forcedGate.code).toBe(0);
        expect(forcedGate.stdout).toContain("Benchmark changed:");

        await writeFile(secondRunJsonPath, originalSecondRunJson, "utf8");

        const humanRun = await runCli(["run", "-a", "noop", "--no-save"], projectDir);
        expect(humanRun.code).toBe(0);
        expect(humanRun.stdout).toContain("EvalForge run");
        expect(humanRun.stdout).toContain("START noop · fix-slugify t1");
        expect(humanRun.stdout).toContain("FAIL noop · fix-slugify t1 · ");
        expect(humanRun.stdout).toMatch(/\(agent \d+ms\)/);
        expect(humanRun.stdout).toContain('reason: check "tests" failed');
        expect(humanRun.stdout).toContain("0/1 trials passed");
        expect(humanRun.stdout).toContain("--no-save");

        const quietRun = await runCli(
            ["run", "-a", "noop", "--no-save", "--quiet"],
            projectDir,
        );
        expect(quietRun.code).toBe(0);
        expect(quietRun.stdout).not.toContain("START noop");
        expect(quietRun.stdout).toContain("FAIL noop");
        expect(quietRun.stdout).toContain("0/1 trials passed");
        expect(JSON.parse(await readFile(path.join(runDir, "run.json"), "utf8"))).toMatchObject({
            id: parsed.id,
        });

        const customReportRun = await runCli(
            ["run", "-a", "noop", "--report", "reports/noop.html"],
            projectDir,
        );
        expect(customReportRun.code).toBe(0);
        const noopReport = await readFile(path.join(projectDir, "reports", "noop.html"), "utf8");
        expect(noopReport).toContain("noop");
        expect(noopReport).toContain("0.0%");

        const badAgent = await runCli(["run", "-a", "ghost"], projectDir);
        expect(badAgent.code).toBe(1);
        expect(badAgent.stderr).toContain('Unknown agent "ghost"');
        expect(badAgent.stderr).toContain("oracle, noop");

        const missingReport = await runCli(["report", "does-not-exist"], projectDir);
        expect(missingReport.code).toBe(1);
        expect(missingReport.stderr).toContain('Run "does-not-exist" not found');
    }, 240_000);
});

function taskYaml(id: string): string {
    return `id: ${id}
name: Task ${id}
repo: app
prompt: Do ${id}.
checks:
  - name: ok
    command: node -e "process.exit(0)"
`;
}

const BATCH_CONFIG = `version: 1
tasksDir: tasks
runsDir: .evalforge/runs
defaults:
  trials: 1
  concurrency: 1
agents:
  noop:
    adapter: noop
`;

describe("evalforge CLI batches, resume and quota", () => {
    it("runs batches with --limit, pauses with exit 3 and resumes into a single run", async () => {
        const cwd = await tempDir();
        await writeFiles(cwd, {
            "evalforge.config.yaml": BATCH_CONFIG,
            "tasks/t1.yaml": taskYaml("t1"),
            "tasks/t2.yaml": taskYaml("t2"),
            "tasks/t3.yaml": taskYaml("t3"),
            "app/README.md": "app\n",
        });

        const first = await runCli(["run", "--limit", "1"], cwd);
        expect(first.code).toBe(3);
        expect(first.stderr).toContain("Paused after processing 1 task(s) with 2 trial(s) remaining.");
        expect(first.stdout).toContain("Checkpoint:");
        const id = /evalforge run --resume (\S+)/.exec(first.stdout)?.[1];
        expect(id).toBeTruthy();
        const runDir = path.join(cwd, ".evalforge", "runs", id!);
        expect(existsSync(path.join(runDir, "checkpoint.json"))).toBe(true);
        expect(existsSync(path.join(runDir, "run.json"))).toBe(false);
        expect(existsSync(path.join(runDir, "report.html"))).toBe(false);

        // `runs --json` stays a list of completed runs; the table shows the incomplete one.
        const runsJson = await runCli(["runs", "--json"], cwd);
        expect(runsJson.code).toBe(0);
        expect(JSON.parse(runsJson.stdout)).toEqual([]);
        const runsTable = await runCli(["runs"], cwd);
        expect(runsTable.code).toBe(0);
        expect(runsTable.stdout).toContain("Incomplete run");
        expect(runsTable.stdout).toContain(id!);
        expect(runsTable.stdout).toContain("1/3 trials");
        expect(runsTable.stdout).toContain("paused by --limit");

        // Conflicting flags are rejected.
        const conflict = await runCli(["run", "--resume", id!, "-a", "noop"], cwd);
        expect(conflict.code).toBe(1);
        expect(conflict.stderr).toContain("--resume cannot be combined with -a/--agent");
        const noSave = await runCli(["run", "--resume", id!, "--no-save"], cwd);
        expect(noSave.code).toBe(1);
        expect(noSave.stderr).toContain("--resume cannot be combined with --no-save");
        const unknown = await runCli(["run", "--resume", "does-not-exist"], cwd);
        expect(unknown.code).toBe(1);
        expect(unknown.stderr).toContain('No resumable checkpoint found for run "does-not-exist"');
        const badLimit = await runCli(["run", "--limit", "0"], cwd);
        expect(badLimit.code).toBe(1);
        expect(badLimit.stderr).toContain("--limit must be a positive integer");

        // Resuming by id with --limit 1 runs only t2 and pauses again; --json reports `pause`.
        const second = await runCli(["run", "--resume", id!, "--limit", "1", "--json"], cwd);
        expect(second.code).toBe(3);
        const partial = JSON.parse(second.stdout) as {
            id: string;
            results: Array<{ taskId: string }>;
            pause: { reason: string; completedTrials: number; totalTrials: number; remainingTrials: number };
        };
        expect(partial.id).toBe(id);
        expect(partial.results.map((trial) => trial.taskId)).toEqual(["t1", "t2"]);
        expect(partial.pause).toMatchObject({
            reason: "limit",
            completedTrials: 2,
            totalTrials: 3,
            remainingTrials: 1,
        });
        expect(existsSync(path.join(runDir, "run.json"))).toBe(false);

        // `--resume` without an id picks the most recent resumable run and completes it.
        const third = await runCli(["run", "--resume"], cwd);
        expect(third.code).toBe(0);
        expect(third.stdout).toContain("Resuming with 2/3 trials already completed");
        expect(third.stdout).toContain("3/3 trials passed (100.0%)");
        expect(third.stdout).toContain(`evalforge report ${id}`);
        const saved = JSON.parse(await readFile(path.join(runDir, "run.json"), "utf8")) as {
            id: string;
            resumedTimes: number;
            results: Array<{ taskId: string }>;
            pause?: unknown;
        };
        // Two resumes: the --limit 1 batch and the final --resume that completed the run.
        expect(saved).toMatchObject({ id: id!, resumedTimes: 2 });
        expect(saved.results.map((trial) => trial.taskId)).toEqual(["t1", "t2", "t3"]);
        expect(saved.pause).toBeUndefined();
        expect(existsSync(path.join(runDir, "checkpoint.json"))).toBe(false);
        expect(await readFile(path.join(runDir, "report.html"), "utf8")).toContain(id!);
        expect(
            (await runCli(["runs", "--json"], cwd)).stdout.trim().startsWith("["),
        ).toBe(true);
        expect(JSON.parse((await runCli(["runs", "--json"], cwd)).stdout)).toHaveLength(1);

        const noMore = await runCli(["run", "--resume"], cwd);
        expect(noMore.code).toBe(1);
        expect(noMore.stderr).toContain("No incomplete runs to resume");
    }, 120_000);

    it("defers quota-aborted trials, pauses with exit 3 and finishes on resume", async () => {
        const cwd = await tempDir();
        const stateFile = path.join(cwd, "agent-state.json");
        const script = `const fs = require("node:fs");
const file = ${JSON.stringify(stateFile)};
const taskId = process.env.EVALFORGE_TASK_ID;
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
if (taskId === "q2" && !state[taskId]) {
  state[taskId] = 1;
  fs.writeFileSync(file, JSON.stringify(state));
  console.error("Error: Free usage limit reached (429)");
  process.exit(1);
}
console.log("ok " + taskId);
`;
        await writeFiles(cwd, {
            "evalforge.config.yaml": `version: 1
tasksDir: tasks
runsDir: .evalforge/runs
defaults:
  trials: 1
  concurrency: 1
agents:
  flaky:
    adapter: command
    command: ${JSON.stringify(process.execPath)}
    args:
      - "-e"
      - ${JSON.stringify(script)}
    quota:
      mode: stop
`,
            "tasks/q1.yaml": taskYaml("q1"),
            "tasks/q2.yaml": taskYaml("q2"),
            "app/README.md": "app\n",
        });

        const first = await runCli(["run"], cwd);
        expect(first.code).toBe(3);
        expect(first.stdout).toContain("PASS flaky · q1 t1");
        expect(first.stdout).toContain("DEFERRED flaky · q2 t1");
        expect(first.stdout).toContain("1/1 trials passed (100.0%)");
        expect(first.stdout).toContain("1 deferred attempt (not scored)");
        expect(first.stderr).toContain(
            'Agent "flaky" hit a quota/rate limit (matched "Free usage limit")',
        );
        const id = /evalforge run --resume (\S+)/.exec(first.stdout)?.[1];
        expect(id).toBeTruthy();
        const runDir = path.join(cwd, ".evalforge", "runs", id!);
        expect(existsSync(path.join(runDir, "run.json"))).toBe(false);
        const checkpoint = JSON.parse(
            await readFile(path.join(runDir, "checkpoint.json"), "utf8"),
        ) as {
            results: Array<{ taskId: string; status: string }>;
            deferred: Array<{ taskId: string; status: string; passed: boolean }>;
            pause: { reason: string; agent: string; mode: string };
        };
        expect(checkpoint.results.map((trial) => trial.taskId)).toEqual(["q1"]);
        expect(checkpoint.deferred).toHaveLength(1);
        expect(checkpoint.deferred[0]).toMatchObject({
            taskId: "q2",
            status: "deferred",
            passed: false,
        });
        expect(checkpoint.pause).toMatchObject({ reason: "quota", agent: "flaky", mode: "stop" });

        const second = await runCli(["run", "--resume", id!], cwd);
        expect(second.code).toBe(0);
        expect(second.stdout).toContain("Resuming with 1/2 trials already completed");
        expect(second.stdout).toContain("2/2 trials passed (100.0%)");
        expect(second.stdout).toContain("1 deferred attempt (not scored)");
        const saved = JSON.parse(await readFile(path.join(runDir, "run.json"), "utf8")) as {
            results: Array<{ taskId: string; status: string; passed: boolean }>;
            deferredAttempts: Array<{ taskId: string; status: string }>;
            resumedTimes: number;
            summary: { totalTrials: number; passedTrials: number };
        };
        expect(saved.results.map((trial) => [trial.taskId, trial.status])).toEqual([
            ["q1", "passed"],
            ["q2", "passed"],
        ]);
        expect(saved.deferredAttempts).toHaveLength(1);
        expect(saved.deferredAttempts[0]).toMatchObject({ taskId: "q2", status: "deferred" });
        expect(saved.resumedTimes).toBe(1);
        expect(saved.summary).toMatchObject({ totalTrials: 2, passedTrials: 2 });
        const html = await readFile(path.join(runDir, "report.html"), "utf8");
        expect(html).toContain("Deferred attempts");
        expect(html).toContain("DEFERRED");
        expect(html).toContain("Resumed 1 time from a checkpoint");
        // Only q2 wrote the marker file, on its first (deferred) attempt.
        const state = JSON.parse(await readFile(stateFile, "utf8")) as Record<string, number>;
        expect(state).toEqual({ q2: 1 });
    }, 120_000);
});
