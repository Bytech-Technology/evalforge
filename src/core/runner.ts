import { randomBytes } from "node:crypto";
import path from "node:path";
import type { LoadedProject, LoadedTask } from "../config/load.js";
import { resolveRuntimeDefaults } from "../config/schema.js";
import { createAdapter } from "../adapters/index.js";
import type { AgentAdapter, AgentOutcome } from "../adapters/types.js";
import { EvalForgeError } from "../utils/errors.js";
import { formatProcessOutput, runShell, truncateText } from "../utils/process.js";
import { runChecks } from "./checks.js";
import { applyReportedAgentMetadata, buildRunManifest } from "./manifest.js";
import {
    commitBaseline,
    createSandbox,
    getDiffStats,
    restoreBaselinePaths,
    type Sandbox,
} from "./sandbox.js";
import { summarizeResults } from "./stats.js";
import type { RunResult, TrialPhase, TrialResult, TrialTimings } from "./types.js";

export interface RunSuiteOptions {
    project: LoadedProject;
    agentNames?: string[];
    taskIds?: string[];
    tags?: string[];
    trials?: number;
    concurrency?: number;
    /** Override del timeout de agente (segundos) para toda la corrida. */
    timeoutSec?: number;
    keepSandboxes?: boolean;
    version: string;
    onTrialDone?: (trial: TrialResult) => Promise<void> | void;
    onProgress?: (event: RunnerEvent) => void;
}

export type RunnerEvent =
    | {
          type: "run:start";
          runId: string;
          totalTrials: number;
          agents: string[];
          tasks: string[];
          trials: number;
      }
    | {
          type: "trial:start";
          index: number;
          totalTrials: number;
          agent: string;
          taskId: string;
          taskName: string;
          trial: number;
      }
    | {
          type: "trial:phase";
          index: number;
          totalTrials: number;
          agent: string;
          taskId: string;
          taskName: string;
          trial: number;
          phase: TrialPhase;
          phaseStartedAt: string;
      }
    | { type: "trial:done"; index: number; totalTrials: number; trial: TrialResult }
    | { type: "run:done"; run: RunResult };

interface TrialJob {
    agent: string;
    adapter: AgentAdapter;
    loaded: LoadedTask;
    trial: number;
}

function makeRunId(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, "0");
    const stamp =
        `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
        `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    return `${stamp}-${randomBytes(2).toString("hex")}`;
}

async function runPool<T, R>(
    items: T[],
    limit: number,
    worker: (item: T) => Promise<R>,
): Promise<R[]> {
    const results: R[] = Array.from({ length: items.length });
    let next = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (true) {
            const current = next;
            next += 1;
            if (current >= items.length) {
                return;
            }
            results[current] = await worker(items[current]);
        }
    });
    await Promise.all(runners);
    return results;
}

const TIMING_KEYS: Record<TrialPhase, keyof TrialTimings> = {
    sandbox: "sandboxMs",
    setup: "setupMs",
    agent: "agentMs",
    protect: "protectMs",
    checks: "checksMs",
    diff: "diffMs",
};

function emptyTimings(): TrialTimings {
    return {
        sandboxMs: 0,
        setupMs: 0,
        agentMs: 0,
        protectMs: 0,
        checksMs: 0,
        diffMs: 0,
    };
}

async function executeTrial(
    job: TrialJob,
    options: RunSuiteOptions,
    onPhase: (phase: TrialPhase) => void,
): Promise<TrialResult> {
    const { agent, adapter, loaded, trial } = job;
    const { task, repoDir, goldenPatchPath } = loaded;
    const project = options.project;
    const runtime = resolveRuntimeDefaults(project.config);
    const started = new Date();
    const startedMs = started.getTime();
    const baseId = `${agent.replace(/[^a-zA-Z0-9._-]+/g, "-")}__${task.id}__t${trial}`;
    const base = {
        id: baseId,
        agent,
        taskId: task.id,
        taskName: task.name,
        trial,
        startedAt: started.toISOString(),
    };
    const timings = emptyTimings();
    let currentPhase: TrialPhase | null = null;
    let phaseStartedMs = startedMs;

    const endPhase = (): void => {
        if (currentPhase === null) {
            return;
        }
        timings[TIMING_KEYS[currentPhase]] += Date.now() - phaseStartedMs;
        currentPhase = null;
    };

    const beginPhase = (phase: TrialPhase): void => {
        endPhase();
        currentPhase = phase;
        phaseStartedMs = Date.now();
        onPhase(phase);
    };

    let sandbox: Sandbox | null = null;
    let result!: TrialResult;

    try {
        const extraExcludes = (project.config.sandbox?.exclude ?? []).map((item) =>
            path.resolve(project.projectRoot, item),
        );
        beginPhase("sandbox");
        sandbox = await createSandbox({
            repoDir,
            excludePaths: [project.tasksDir, project.runsDir, ...extraExcludes],
            linkNodeModules: runtime.linkNodeModules,
        });
        endPhase();

        const setupLogs: string[] = [];
        if (task.setup.length > 0) {
            beginPhase("setup");
            for (const command of task.setup) {
                const setup = await runShell(command, {
                    cwd: sandbox.dir,
                    timeoutMs: Math.round(runtime.setupTimeoutSec * 1000),
                });
                const output = truncateText(formatProcessOutput(setup), runtime.maxOutputChars);
                setupLogs.push([`$ ${command}`, output].filter(Boolean).join("\n"));
                if (setup.timedOut || setup.exitCode !== 0) {
                    endPhase();
                    const finished = new Date();
                    result = {
                        ...base,
                        passed: false,
                        status: "failed",
                        error: `Setup command failed (exit ${setup.exitCode ?? "null"}${setup.timedOut ? ", timed out" : ""}): ${command}`,
                        checks: [],
                        diff: null,
                        durationMs: finished.getTime() - startedMs,
                        timings: { ...timings },
                        finishedAt: finished.toISOString(),
                    };
                    if (options.keepSandboxes) {
                        result.sandboxPath = sandbox.dir;
                        sandbox = null;
                    }
                    await options.onTrialDone?.(result);
                    return result;
                }
            }
            sandbox.baselineSha = (await commitBaseline(sandbox.dir)) ?? sandbox.baselineSha;
            endPhase();
        }

        const agentTimeoutSec =
            options.timeoutSec ??
            task.timeoutSec ??
            project.config.agents[agent]?.timeoutSec ??
            runtime.timeoutSec;

        beginPhase("agent");
        let agentOutcome: AgentOutcome;
        try {
            agentOutcome = await adapter.run({
                prompt: task.prompt,
                taskId: task.id,
                taskName: task.name,
                workdir: sandbox.dir,
                goldenPatchPath,
                timeoutMs: Math.round(agentTimeoutSec * 1000),
                trial,
            });
        } catch (error) {
            agentOutcome = {
                status: "error",
                durationMs: 0,
                transcript: "",
                error: `Adapter crashed: ${(error as Error).message}`,
            };
        }
        endPhase();

        // Las rutas protegidas (p. ej. los tests) vuelven al baseline antes de evaluar:
        // un agente no puede aprobar editando o borrando los checks.
        let protectError: string | null = null;
        if (task.protect.length > 0) {
            beginPhase("protect");
            const restored = await restoreBaselinePaths(sandbox.dir, sandbox.baselineSha, task.protect);
            if (!restored.ok) {
                protectError = `Could not restore protected paths (${task.protect.join(", ")}): ${truncateText(restored.output, 400)}`;
            }
            endPhase();
        }

        // El diff se mide antes de los checks para que los artefactos que generen
        // (dist, coverage, logs) no se confundan con cambios del agente. Se captura
        // también el parche unificado por archivo para el reporte HTML.
        beginPhase("diff");
        const diff = await getDiffStats(sandbox.dir, sandbox.baselineSha, { patch: true });
        endPhase();

        beginPhase("checks");
        const checks = await runChecks(task.checks, sandbox.dir, {
            defaultTimeoutMs: Math.round(runtime.timeoutSec * 1000),
            maxOutputChars: runtime.maxOutputChars,
        });
        endPhase();

        const passed =
            agentOutcome.status === "completed" &&
            protectError === null &&
            checks.every((check) => check.passed);

        const combinedTranscript = [setupLogs.join("\n\n"), agentOutcome.transcript]
            .filter((part) => part.trim().length > 0)
            .join("\n\n");
        agentOutcome = {
            ...agentOutcome,
            transcript: truncateText(combinedTranscript, runtime.maxOutputChars),
        };

        const finished = new Date();
        const failureMessage =
            protectError ??
            (agentOutcome.status !== "completed"
                ? agentOutcome.error ?? `Agent ${agentOutcome.status}`
                : undefined);
        result = {
            ...base,
            passed,
            status: passed ? "passed" : "failed",
            checks,
            agentOutcome,
            diff,
            durationMs: finished.getTime() - startedMs,
            timings: { ...timings },
            finishedAt: finished.toISOString(),
            ...(failureMessage ? { error: failureMessage } : {}),
        };
        if (options.keepSandboxes) {
            result.sandboxPath = sandbox.dir;
            sandbox = null;
        }
    } catch (error) {
        endPhase();
        const finished = new Date();
        result = {
            ...base,
            passed: false,
            status: "failed",
            error: `Harness error: ${(error as Error).message}`,
            checks: [],
            diff: null,
            durationMs: finished.getTime() - startedMs,
            timings: { ...timings },
            finishedAt: finished.toISOString(),
        };
    } finally {
        if (sandbox) {
            await sandbox.cleanup().catch(() => {});
        }
    }

    await options.onTrialDone?.(result);
    return result;
}

export async function runSuite(options: RunSuiteOptions): Promise<RunResult> {
    const project = options.project;
    if (project.tasks.length === 0) {
        throw new EvalForgeError(`No tasks found in ${project.tasksDir}. Add a task YAML file first.`);
    }
    const configAgents = Object.keys(project.config.agents);
    if (configAgents.length === 0) {
        throw new EvalForgeError(`No agents configured in ${path.basename(project.configPath)}.`);
    }

    const requestedAgents =
        options.agentNames && options.agentNames.length > 0 ? options.agentNames : configAgents;
    const selectedAgents = [...new Set(requestedAgents)];
    for (const agent of selectedAgents) {
        if (!(agent in project.config.agents)) {
            throw new EvalForgeError(
                `Unknown agent "${agent}". Configured agents: ${configAgents.join(", ")}.`,
            );
        }
    }

    const taskIds = (options.taskIds ?? []).filter((id) => id.length > 0);
    const tags = (options.tags ?? []).filter((tag) => tag.length > 0);
    if (taskIds.length > 0) {
        const known = new Set(project.tasks.map((loaded) => loaded.task.id));
        const missing = taskIds.filter((id) => !known.has(id));
        if (missing.length > 0) {
            throw new EvalForgeError(`Unknown task id(s): ${missing.join(", ")}.`);
        }
    }
    const tasks = project.tasks.filter(
        (loaded) =>
            (taskIds.length === 0 || taskIds.includes(loaded.task.id)) &&
            (tags.length === 0 || tags.some((tag) => loaded.task.tags.includes(tag))),
    );
    if (tasks.length === 0) {
        throw new EvalForgeError("No tasks matched the selected filters.");
    }

    const runtime = resolveRuntimeDefaults(project.config);
    const trials = options.trials ?? runtime.trials;
    if (!Number.isInteger(trials) || trials < 1 || trials > 50) {
        throw new EvalForgeError("trials must be an integer between 1 and 50.");
    }
    const concurrency = options.concurrency ?? runtime.concurrency;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
        throw new EvalForgeError("concurrency must be an integer between 1 and 32.");
    }
    if (options.timeoutSec !== undefined && !(options.timeoutSec > 0)) {
        throw new EvalForgeError("timeout must be a positive number of seconds.");
    }

    const adapters = new Map<string, AgentAdapter>(
        selectedAgents.map((name) => [name, createAdapter(name, project.config.agents[name])]),
    );
    const manifest = await buildRunManifest(project, tasks, {
        agentNames: selectedAgents,
        version: options.version,
    });

    const jobs: TrialJob[] = [];
    for (const loaded of tasks) {
        for (const agent of selectedAgents) {
            for (let trial = 1; trial <= trials; trial++) {
                jobs.push({ agent, adapter: adapters.get(agent)!, loaded, trial });
            }
        }
    }

    const started = new Date();
    const runId = makeRunId(started);
    const totalTrials = jobs.length;
    options.onProgress?.({
        type: "run:start",
        runId,
        totalTrials,
        agents: selectedAgents,
        tasks: tasks.map((loaded) => loaded.task.id),
        trials,
    });

    let startedCount = 0;
    let finishedCount = 0;
    const results = await runPool(jobs, concurrency, async (job) => {
        startedCount += 1;
        const index = startedCount;
        options.onProgress?.({
            type: "trial:start",
            index,
            totalTrials,
            agent: job.agent,
            taskId: job.loaded.task.id,
            taskName: job.loaded.task.name,
            trial: job.trial,
        });
        const trialResult = await executeTrial(job, options, (phase) => {
            options.onProgress?.({
                type: "trial:phase",
                index,
                totalTrials,
                agent: job.agent,
                taskId: job.loaded.task.id,
                taskName: job.loaded.task.name,
                trial: job.trial,
                phase,
                phaseStartedAt: new Date().toISOString(),
            });
        });
        finishedCount += 1;
        options.onProgress?.({
            type: "trial:done",
            index: finishedCount,
            totalTrials,
            trial: trialResult,
        });
        return trialResult;
    });

    const finished = new Date();
    const durationMs = finished.getTime() - started.getTime();
    const finalManifest = applyReportedAgentMetadata(manifest, results);
    const run: RunResult = {
        id: runId,
        schemaVersion: 3,
        startedAt: started.toISOString(),
        finishedAt: finished.toISOString(),
        durationMs,
        evalforgeVersion: options.version,
        trialsPerTask: trials,
        concurrency,
        agents: selectedAgents,
        tasks: tasks.map((loaded) => ({
            id: loaded.task.id,
            name: loaded.task.name,
            tags: loaded.task.tags,
        })),
        manifest: finalManifest,
        results,
        summary: summarizeResults(results, durationMs),
    };
    options.onProgress?.({ type: "run:done", run });
    return run;
}
