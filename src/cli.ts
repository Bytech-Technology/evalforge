#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command, InvalidArgumentError } from "commander";
import pc from "picocolors";
import { findConfigFile, loadProject } from "./config/load.js";
import { compareRuns } from "./core/compare.js";
import { runSuite } from "./core/runner.js";
import {
    getLatestResumableRun,
    getLatestRun,
    listResumableRuns,
    listRuns,
    loadRun,
    runDir,
    saveRun,
    writeFileAtomic,
} from "./core/storage.js";
import type { RunResult } from "./core/types.js";
import { verifyTasks } from "./core/verify.js";
import { formatComparison } from "./report/compare.js";
import { formatRunSummary, formatTrialLines, renderTable } from "./report/console.js";
import { renderReport } from "./report/html.js";
import { ProgressRenderer, trialKey } from "./report/progress.js";
import { scaffoldProject } from "./scaffold.js";
import { EvalForgeError } from "./utils/errors.js";
import {
    formatCostValue,
    formatDuration,
    formatPercent,
    formatUtc,
} from "./utils/format.js";
import { log } from "./utils/logger.js";
import { truncateText } from "./utils/process.js";
import { getVersion } from "./version.js";

interface RunCommandOptions {
    config?: string;
    agent: string[];
    task: string[];
    tag: string[];
    trials?: number;
    concurrency?: number;
    timeout?: number;
    keepSandboxes: boolean;
    json: boolean;
    quiet: boolean;
    report?: string;
    save: boolean;
    open: boolean;
    /** `--resume` alone yields true; `--resume <runId>` yields the id. */
    resume?: string | boolean;
    limit?: number;
}

function collect(value: string, previous: string[]): string[] {
    return [...previous, value];
}

function parseNumber(value: string, flag: string): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        throw new InvalidArgumentError(`${flag} must be a number.`);
    }
    return parsed;
}

function resolveConfigPath(cwd: string, explicit?: string): string {
    if (explicit) {
        const resolved = path.resolve(cwd, explicit);
        if (!existsSync(resolved)) {
            throw new EvalForgeError(`Config file not found: ${resolved}`);
        }
        return resolved;
    }
    const detected = findConfigFile(cwd);
    if (!detected) {
        throw new EvalForgeError(
            `No evalforge.config.yaml found in ${cwd}. Run "evalforge init" to create a sample project, or pass --config <path>.`,
        );
    }
    return detected;
}

function displayPath(cwd: string, target: string): string {
    const rel = path.relative(cwd, target);
    if (rel === "") {
        return ".";
    }
    return rel.startsWith("..") || path.isAbsolute(rel) ? target : rel;
}

function openInBrowser(target: string): void {
    const isWindows = process.platform === "win32";
    const command = isWindows ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
    const args = isWindows ? ["/c", "start", "", target] : [target];
    try {
        const child = spawn(command, args, {
            stdio: "ignore",
            detached: true,
            windowsHide: true,
        });
        child.on("error", () => {
            log.warn(`Could not open the report automatically. Open it manually: ${target}`);
        });
        child.unref();
    } catch {
        log.warn(`Could not open the report automatically. Open it manually: ${target}`);
    }
}

export function buildProgram(): Command {
    const version = getVersion();
    const program = new Command();

    program
        .name("evalforge")
        .description(
            "Local benchmark harness for coding agents: reproducible tasks, sandboxed runs, pass/fail checks, cost and token tracking, and shareable HTML reports.",
        )
        .version(version, "-v, --version", "print the EvalForge version")
        .helpOption("-h, --help", "display help for command")
        .showHelpAfterError("(run with --help for usage)");

    program
        .command("init")
        .description("create a sample EvalForge project that runs without API keys")
        .argument("[dir]", "target directory", ".")
        .action(async (dir: string) => {
            const cwd = process.cwd();
            const target = path.resolve(cwd, dir);
            const created = await scaffoldProject(target);
            log.success(`Created EvalForge sample project in ${target}`);
            for (const file of created) {
                log.dim(`  ${path.relative(target, file).split(path.sep).join("/")}`);
            }
            const rel = displayPath(cwd, target);
            log.info("");
            log.title("Next steps:");
            if (rel !== ".") {
                log.info(`  cd ${rel}`);
            }
            log.info("  evalforge validate");
            log.info("  evalforge run");
            log.info("  evalforge report --open");
        });

    program
        .command("validate")
        .description("validate the config, tasks, repos and golden patches")
        .option("-c, --config <path>", "path to evalforge.config.yaml")
        .option(
            "--verify",
            "also apply each goldenPatch and run its checks in a throwaway sandbox",
            false,
        )
        .action(async (options: { config?: string; verify: boolean }) => {
            const cwd = process.cwd();
            const project = await loadProject(resolveConfigPath(cwd, options.config));
            const agents = Object.entries(project.config.agents);
            const problems: string[] = [];

            log.title(displayPath(cwd, project.configPath));
            log.info(
                `${agents.length} agent${agents.length === 1 ? "" : "s"}: ${
                    agents.map(([name, agent]) => `${name} (${agent.adapter})`).join(", ") ||
                    "none configured"
                }`,
            );
            if (agents.length === 0) {
                problems.push("No agents configured. Add at least one under `agents:`.");
            }

            log.info(
                `${project.tasks.length} task${project.tasks.length === 1 ? "" : "s"} in ${displayPath(cwd, project.tasksDir)}:`,
            );
            if (project.tasks.length === 0) {
                problems.push(`No task files found in ${project.tasksDir}.`);
            }

            for (const loaded of project.tasks) {
                const { task, repoDir, goldenPatchPath } = loaded;
                log.info(
                    `  ${pc.bold(task.id)}  ${task.name}${
                        task.tags.length > 0 ? pc.dim(`  [${task.tags.join(", ")}]`) : ""
                    }`,
                );
                log.dim(
                    `    repo: ${task.repo} · checks: ${task.checks
                        .map((check) => check.name)
                        .join(", ")}${
                        task.protect.length > 0 ? ` · protect: ${task.protect.join(", ")}` : ""
                    }`,
                );
                if (!existsSync(repoDir)) {
                    problems.push(`Task "${task.id}": repo directory not found: ${repoDir}`);
                }
                if (goldenPatchPath && !existsSync(goldenPatchPath)) {
                    problems.push(`Task "${task.id}": goldenPatch not found: ${goldenPatchPath}`);
                }
            }

            for (const [name, agent] of agents) {
                if (agent.adapter !== "openai") {
                    continue;
                }
                if (!process.env[agent.apiKeyEnv]) {
                    log.warn(
                        `Agent "${name}": environment variable ${agent.apiKeyEnv} is not set; requests will be sent without an Authorization header.`,
                    );
                }
            }

            if (problems.length > 0) {
                throw new EvalForgeError(`Validation failed:\n  - ${problems.join("\n  - ")}`);
            }

            if (options.verify) {
                log.info("");
                log.title("Verifying tasks (goldenPatch + checks in a sandbox):");
                const verified = await verifyTasks(project);
                for (const result of verified) {
                    if (result.ok) {
                        log.success(`  ${result.taskId} verified in ${formatDuration(result.durationMs)}`);
                    } else {
                        problems.push(`Task "${result.taskId}": ${result.error ?? "verification failed"}`);
                        log.error(`  ${result.taskId}: ${result.error ?? "verification failed"}`);
                    }
                }
                if (problems.length > 0) {
                    throw new EvalForgeError(
                        `Verification failed:\n  - ${problems.join("\n  - ")}`,
                    );
                }
                log.success(`All ${verified.length} task${verified.length === 1 ? "" : "s"} verified.`);
            }

            log.success("Project is valid.");
        });

    program
        .command("run")
        .description("run the benchmark suite across the selected agents and tasks")
        .option("-c, --config <path>", "path to evalforge.config.yaml")
        .option("-a, --agent <name>", "agent to run (repeatable; default: all)", collect, [])
        .option("-t, --task <id>", "task id to run (repeatable; default: all)", collect, [])
        .option("--tag <tag>", "only run tasks with this tag (repeatable)", collect, [])
        .option(
            "-n, --trials <count>",
            "trials per task per agent (default from config)",
            (value: string) => parseNumber(value, "--trials"),
        )
        .option(
            "-j, --concurrency <count>",
            "max trials running in parallel (default from config)",
            (value: string) => parseNumber(value, "--concurrency"),
        )
        .option(
            "--timeout <seconds>",
            "override the agent timeout in seconds",
            (value: string) => parseNumber(value, "--timeout"),
        )
        .option("--keep-sandboxes", "keep sandbox directories for debugging", false)
        .option("--quiet", "hide live progress output (trials, summary and paths are still printed)", false)
        .option("--json", "print the full run result as JSON to stdout", false)
        .option("--report <path>", "write the HTML report to this path")
        .option("--no-save", "do not save the run in runsDir")
        .option(
            "--resume [runId]",
            "resume an incomplete run from its checkpoint (default: the most recent resumable run)",
        )
        .option(
            "--limit <count>",
            "run only the next N tasks with pending trials, then pause with a resumable checkpoint",
            (value: string) => parseNumber(value, "--limit"),
        )
        .option("--open", "open the HTML report in the browser when the run finishes", false)
        .action(async (options: RunCommandOptions) => {
            const cwd = process.cwd();
            const project = await loadProject(resolveConfigPath(cwd, options.config));
            const json = options.json;
            const progress = json ? null : new ProgressRenderer({ quiet: options.quiet });
            const resumeRequested = options.resume !== undefined && options.resume !== false;
            if (resumeRequested) {
                if (options.save === false) {
                    throw new EvalForgeError(
                        "--resume cannot be combined with --no-save: a resumed run needs its checkpoint.",
                    );
                }
                const conflicts = [
                    options.agent.length > 0 ? "-a/--agent" : null,
                    options.task.length > 0 ? "-t/--task" : null,
                    options.tag.length > 0 ? "--tag" : null,
                    options.trials !== undefined ? "-n/--trials" : null,
                ].filter((item): item is string => item !== null);
                if (conflicts.length > 0) {
                    throw new EvalForgeError(
                        `--resume cannot be combined with ${conflicts.join(", ")}: a resumed run uses its saved plan.`,
                    );
                }
            }
            if (
                options.limit !== undefined &&
                (!Number.isInteger(options.limit) || options.limit < 1)
            ) {
                throw new EvalForgeError("--limit must be a positive integer number of tasks.");
            }
            let resumeRunId: string | undefined;
            if (resumeRequested) {
                if (typeof options.resume === "string" && options.resume.length > 0) {
                    resumeRunId = options.resume;
                } else {
                    const latest = await getLatestResumableRun(project.runsDir);
                    if (!latest) {
                        throw new EvalForgeError(
                            `No incomplete runs to resume in ${displayPath(cwd, project.runsDir)}.`,
                        );
                    }
                    resumeRunId = latest.id;
                }
            }
            let run: RunResult;
            try {
                run = await runSuite({
                    project,
                    agentNames: options.agent,
                    taskIds: options.task,
                    tags: options.tag,
                    trials: options.trials,
                    concurrency: options.concurrency,
                    timeoutSec: options.timeout,
                    keepSandboxes: options.keepSandboxes,
                    version,
                    checkpoint: options.save,
                    resumeRunId,
                    limitTasks: options.limit,
                    onProgress: json
                        ? undefined
                        : (event) => {
                              switch (event.type) {
                                  case "run:start":
                                      log.title(`EvalForge run ${event.runId}`);
                                      if (event.resumed) {
                                          log.dim(
                                              `Resuming with ${event.completedTrials ?? 0}/${event.totalTrials} trials already completed · ${event.agents.length} agent${
                                                  event.agents.length === 1 ? "" : "s"
                                              } · ${event.tasks.length} task${
                                                  event.tasks.length === 1 ? "" : "s"
                                              } · ${event.trials} trial${event.trials === 1 ? "" : "s"} per task`,
                                          );
                                      } else {
                                          log.dim(
                                              `${event.totalTrials} trials · ${event.agents.length} agent${
                                                  event.agents.length === 1 ? "" : "s"
                                              } · ${event.tasks.length} task${
                                                  event.tasks.length === 1 ? "" : "s"
                                              } · ${event.trials} trial${event.trials === 1 ? "" : "s"} per task`,
                                          );
                                      }
                                      log.info("");
                                      break;
                                  case "trial:start":
                                      progress?.start({
                                          agent: event.agent,
                                          taskId: event.taskId,
                                          trial: event.trial,
                                      });
                                      break;
                                  case "trial:phase":
                                      progress?.phase(
                                          trialKey(event.agent, event.taskId, event.trial),
                                          event.phase,
                                          Date.parse(event.phaseStartedAt),
                                      );
                                      break;
                                  case "trial:done":
                                  case "trial:deferred":
                                      progress?.done(
                                          trialKey(
                                              event.trial.agent,
                                              event.trial.taskId,
                                              event.trial.trial,
                                          ),
                                      );
                                      for (const line of formatTrialLines(event.trial)) {
                                          log.info(line);
                                      }
                                      break;
                                  case "quota:wait":
                                      log.warn(
                                          `Quota/rate limit on ${event.agent}: waiting ${formatDuration(event.delayMs)} before ${event.hasProbe ? "probing" : "retrying"} (attempt ${event.attempt}, waited ${formatDuration(event.waitedMs)})`,
                                      );
                                      break;
                                  case "quota:retry":
                                      log.info(
                                          `Quota/rate limit on ${event.agent} cleared; retrying (attempt ${event.attempt})`,
                                      );
                                      break;
                                  case "run:paused":
                                      progress?.stop();
                                      log.info("");
                                      log.info(formatRunSummary(event.run));
                                      break;
                                  case "run:done":
                                      progress?.stop();
                                      log.info("");
                                      log.info(formatRunSummary(event.run));
                                      break;
                                  default:
                                      break;
                              }
                          },
                });
            } finally {
                progress?.stop();
            }

            const paused = run.pause;
            let reportPath: string | null = null;
            if (!paused) {
                const html = renderReport(run);
                if (options.save) {
                    const dir = await saveRun(project.runsDir, run);
                    reportPath = options.report
                        ? path.resolve(cwd, options.report)
                        : path.join(dir, "report.html");
                    await writeFileAtomic(reportPath, html);
                } else if (options.report) {
                    reportPath = path.resolve(cwd, options.report);
                    await writeFileAtomic(reportPath, html);
                }
            }

            if (json) {
                process.stdout.write(`${JSON.stringify(run, null, 2)}\n`);
                if (paused) {
                    process.exitCode = 3;
                }
                return;
            }

            if (paused) {
                log.info("");
                log.warn(paused.message);
                log.dim(
                    `${paused.completedTrials}/${paused.totalTrials} trials completed · ${paused.remainingTrials} remaining${
                        paused.deferredTrials > 0
                            ? ` · ${paused.deferredTrials} deferred attempt${paused.deferredTrials === 1 ? "" : "s"}`
                            : ""
                    }`,
                );
                if (options.save) {
                    log.dim(`Checkpoint: ${displayPath(cwd, runDir(project.runsDir, run.id))}`);
                    log.dim(`Resume later with: evalforge run --resume ${run.id}`);
                } else {
                    log.dim("Run was not saved (--no-save); paused trials were not persisted.");
                }
                process.exitCode = 3;
                return;
            }

            if (reportPath) {
                log.info("");
                if (options.save) {
                    log.success(
                        `Saved run ${run.id} to ${displayPath(cwd, runDir(project.runsDir, run.id))}`,
                    );
                }
                log.success(`HTML report: ${displayPath(cwd, reportPath)}`);
                if (options.save) {
                    log.dim(`Open it later with: evalforge report ${run.id} --open`);
                }
                if (options.open) {
                    openInBrowser(reportPath);
                }
            } else {
                log.info("");
                log.dim('Run was not saved (--no-save). Use --report <path> to write an HTML report.');
            }
        });

    program
        .command("runs")
        .description("list saved runs, newest first")
        .option("-c, --config <path>", "path to evalforge.config.yaml")
        .option("--json", "print saved run metadata as JSON", false)
        .action(async (options: { config?: string; json: boolean }) => {
            const cwd = process.cwd();
            const project = await loadProject(resolveConfigPath(cwd, options.config));
            const runs = await listRuns(project.runsDir);
            const resumable = await listResumableRuns(project.runsDir);
            if (options.json) {
                process.stdout.write(`${JSON.stringify(runs, null, 2)}\n`);
                return;
            }
            if (runs.length === 0) {
                if (resumable.length === 0) {
                    log.info(
                        `No saved runs in ${displayPath(cwd, project.runsDir)}. Run "evalforge run" first.`,
                    );
                    return;
                }
                log.info(`No completed runs yet in ${displayPath(cwd, project.runsDir)}.`);
            }
            const rows = runs.map((item) => [
                item.id,
                item.suiteFingerprint ? item.suiteFingerprint.slice(0, 12) : "-",
                item.environmentFingerprint ? item.environmentFingerprint.slice(0, 12) : "-",
                formatUtc(item.startedAt),
                truncateText(item.agents.join(", "), 28),
                String(item.totalTrials),
                `${item.passedTrials}/${item.totalTrials} (${formatPercent(item.passRate)})`,
                formatDuration(item.durationMs),
                formatCostValue(item),
            ]);
            if (rows.length > 0) {
                log.info(
                    renderTable(
                        ["Run", "Suite", "Env", "Started", "Agents", "Trials", "Passed", "Duration", "Cost"],
                        rows,
                        [
                            "left",
                            "left",
                            "left",
                            "left",
                            "left",
                            "right",
                            "right",
                            "right",
                            "right",
                        ],
                    ),
                );
            }
            if (resumable.length > 0) {
                log.info("");
                log.info(
                    `Incomplete ${resumable.length === 1 ? "run" : "runs"} (resume with "evalforge run --resume [runId]"):`,
                );
                for (const item of resumable) {
                    log.info(
                        `  ${item.id}  ${item.completedTrials}/${item.totalTrials} trials · ${item.agents.join(", ")} · ${
                            item.pauseReason === "quota"
                                ? `paused by quota${item.pausedAgent ? ` (${item.pausedAgent})` : ""}`
                                : item.pauseReason === "limit"
                                  ? "paused by --limit"
                                  : "in progress when interrupted"
                        }`,
                    );
                }
            }
        });

    program
        .command("compare")
        .description("compare two saved runs, highlighting task regressions and improvements")
        .argument("<base>", "base run id")
        .argument("[candidate]", "candidate run id (default: the latest saved run)")
        .option("-c, --config <path>", "path to evalforge.config.yaml")
        .option("--json", "print the comparison as JSON", false)
        .option(
            "--fail-on-regression",
            "exit with code 1 when a task regresses or the overall pass rate drops",
            false,
        )
        .option(
            "--allow-incompatible-suites",
            "force comparison across changed suites; gates only on compatible common tasks",
            false,
        )
        .action(
            async (
                baseId: string,
                candidateId: string | undefined,
                options: {
                    config?: string;
                    json: boolean;
                    failOnRegression: boolean;
                    allowIncompatibleSuites: boolean;
                },
            ) => {
                const cwd = process.cwd();
                const project = await loadProject(resolveConfigPath(cwd, options.config));
                const resolveId = async (id: string | undefined): Promise<string> => {
                    if (id && id !== "latest") {
                        return id;
                    }
                    const latest = await getLatestRun(project.runsDir);
                    if (!latest) {
                        throw new EvalForgeError(
                            `No saved runs in ${project.runsDir}. Run "evalforge run" first.`,
                        );
                    }
                    return latest.id;
                };
                const base = await loadRun(project.runsDir, await resolveId(baseId));
                const candidate = await loadRun(project.runsDir, await resolveId(candidateId));
                const comparison = compareRuns(base, candidate);

                if (options.json) {
                    process.stdout.write(`${JSON.stringify(comparison, null, 2)}\n`);
                } else {
                    log.info(formatComparison(comparison));
                }

                if (options.failOnRegression) {
                    let failure: string | null = null;
                    if (comparison.benchmarkChanged && !options.allowIncompatibleSuites) {
                        failure =
                            "benchmark changed; refusing to gate across incompatible suites (run compare without --fail-on-regression for an informational diff, or pass --allow-incompatible-suites to gate only on comparable tasks)";
                    } else if (comparison.regressions.length > 0) {
                        failure = comparison.regressions
                            .map((row) => `${row.agent} · ${row.taskId}`)
                            .join(", ");
                    } else if (!comparison.benchmarkChanged && comparison.deltaPassRate < 0) {
                        failure = `overall pass rate ${formatPercent(comparison.base.passRate)} → ${formatPercent(comparison.candidate.passRate)}`;
                    }
                    if (failure) {
                        log.error(`Regression gate failed: ${failure}`);
                        process.exitCode = 1;
                    }
                }
            },
        );

    program
        .command("report")
        .description("generate the HTML report for a saved run (default: the latest one)")
        .argument("[runId]", "run id (or 'latest')")
        .option("-c, --config <path>", "path to evalforge.config.yaml")
        .option(
            "-o, --output <path>",
            "write the report to this path instead of runsDir/<runId>/report.html",
        )
        .option("--open", "open the report in the browser", false)
        .action(
            async (
                runId: string | undefined,
                options: { config?: string; output?: string; open: boolean },
            ) => {
                const cwd = process.cwd();
                const project = await loadProject(resolveConfigPath(cwd, options.config));
                let id = runId;
                if (!id || id === "latest") {
                    const latest = await getLatestRun(project.runsDir);
                    if (!latest) {
                        throw new EvalForgeError(
                            `No saved runs in ${project.runsDir}. Run "evalforge run" first.`,
                        );
                    }
                    id = latest.id;
                }
                const run: RunResult = await loadRun(project.runsDir, id);
                const html = renderReport(run);
                const outputPath = options.output
                    ? path.resolve(cwd, options.output)
                    : path.join(runDir(project.runsDir, id), "report.html");
                await writeFileAtomic(outputPath, html);
                log.success(
                    `Report for run ${id} written to ${displayPath(cwd, outputPath)}`,
                );
                if (options.open) {
                    openInBrowser(outputPath);
                }
            },
        );

    return program;
}

export async function main(argv: string[] = process.argv): Promise<void> {
    const program = buildProgram();
    await program.parseAsync(argv);
}

function isEntryPoint(): boolean {
    const entry = process.argv[1];
    if (!entry) {
        return false;
    }
    try {
        return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
}

if (isEntryPoint()) {
    main().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        log.error(message);
        process.exitCode = 1;
    });
}
