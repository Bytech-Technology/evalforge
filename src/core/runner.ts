import { randomBytes } from "node:crypto";
import path from "node:path";
import type { LoadedProject, LoadedTask } from "../config/load.js";
import { resolveRuntimeDefaults, type QuotaPolicyConfig } from "../config/schema.js";
import { createAdapter } from "../adapters/index.js";
import type { AgentAdapter, AgentOutcome } from "../adapters/types.js";
import { EvalForgeError } from "../utils/errors.js";
import { formatProcessOutput, runShell, truncateText } from "../utils/process.js";
import { runChecks } from "./checks.js";
import { applyReportedAgentMetadata, buildRunManifest } from "./manifest.js";
import { findQuotaMatch, runQuotaProbe, sleep, type QuotaMatch } from "./quota.js";
import {
    commitBaseline,
    createSandbox,
    getDiffStats,
    restoreBaselinePaths,
    type Sandbox,
} from "./sandbox.js";
import { summarizeResults } from "./stats.js";
import { deleteCheckpoint, loadCheckpoint, writeCheckpoint } from "./storage.js";
import type {
    RunCheckpoint,
    RunManifest,
    RunPauseInfo,
    RunPauseReason,
    RunPlan,
    RunResult,
    TrialPhase,
    TrialResult,
    TrialTimings,
} from "./types.js";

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
    /**
     * Persist incremental state in `<runsDir>/<runId>/checkpoint.json` after every trial so an
     * interrupted or quota-paused run can be continued later with `resumeRunId`. Opt-in: library
     * callers that do not pass it keep the in-memory only behaviour.
     */
    checkpoint?: boolean;
    /** Continue an incomplete run from its saved checkpoint (same run id and plan). */
    resumeRunId?: string;
    /** Process only the next N tasks that still have pending trials, then pause. */
    limitTasks?: number;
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
          /** Trials already completed and restored from a checkpoint when resuming. */
          completedTrials?: number;
          resumed?: boolean;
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
    | {
          type: "trial:deferred";
          index: number;
          totalTrials: number;
          trial: TrialResult;
          matched: string;
          context: string;
          mode: "stop" | "wait";
      }
    | {
          type: "quota:wait";
          index: number;
          totalTrials: number;
          agent: string;
          delayMs: number;
          waitedMs: number;
          attempt: number;
          hasProbe: boolean;
      }
    | { type: "quota:retry"; index: number; totalTrials: number; agent: string; attempt: number }
    | { type: "run:paused"; run: RunResult; pause: RunPauseInfo }
    | { type: "run:done"; run: RunResult };

interface TrialJob {
    agent: string;
    adapter: AgentAdapter;
    loaded: LoadedTask;
    trial: number;
    /** 1-based position of the job in the planned run (stable across resumes). */
    index: number;
}

interface TrialExecution {
    result: TrialResult;
    /** Present when the agent outcome matched the agent's quota/rate-limit policy. */
    deferred?: {
        match: QuotaMatch;
        mode: "stop" | "wait";
    };
}

function makeRunId(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, "0");
    const stamp =
        `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
        `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    return `${stamp}-${randomBytes(2).toString("hex")}`;
}

function jobKey(agent: string, taskId: string, trial: number): string {
    return `${agent}\u0000${taskId}\u0000${trial}`;
}

async function runPool<T>(
    items: T[],
    limit: number,
    worker: (item: T) => Promise<void>,
): Promise<void> {
    let next = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (true) {
            const current = next;
            next += 1;
            if (current >= items.length) {
                return;
            }
            await worker(items[current]);
        }
    });
    await Promise.all(runners);
}

/** FIFO async mutex: one waiter/probe at a time per agent. */
class AsyncGate {
    private tail: Promise<void> = Promise.resolve();

    async acquire(): Promise<() => void> {
        let release!: () => void;
        const next = new Promise<void>((resolve) => {
            release = resolve;
        });
        const previous = this.tail;
        this.tail = previous.then(() => next);
        await previous;
        return release;
    }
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
): Promise<TrialExecution> {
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
    const quotaPolicy: QuotaPolicyConfig | undefined = project.config.agents[agent]?.quota;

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
                    const result: TrialResult = {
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
                    return { result };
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

        // Quota/rate-limit events are not agent failures: defer the trial before grading it.
        const quotaMatch = findQuotaMatch(quotaPolicy, agentOutcome);
        if (quotaMatch && quotaPolicy) {
            const finished = new Date();
            const result: TrialResult = {
                ...base,
                passed: false,
                status: "deferred",
                error: `Quota/rate limit (matched "${quotaMatch.matched}"): ${quotaMatch.context}`,
                checks: [],
                agentOutcome,
                diff: null,
                durationMs: finished.getTime() - startedMs,
                timings: { ...timings },
                finishedAt: finished.toISOString(),
            };
            if (options.keepSandboxes) {
                result.sandboxPath = sandbox.dir;
                sandbox = null;
            }
            return { result, deferred: { match: quotaMatch, mode: quotaPolicy.mode } };
        }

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
        const result: TrialResult = {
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
        return { result };
    } catch (error) {
        endPhase();
        const finished = new Date();
        return {
            result: {
                ...base,
                passed: false,
                status: "failed",
                error: `Harness error: ${(error as Error).message}`,
                checks: [],
                diff: null,
                durationMs: finished.getTime() - startedMs,
                timings: { ...timings },
                finishedAt: finished.toISOString(),
            },
        };
    } finally {
        if (sandbox) {
            await sandbox.cleanup().catch(() => {});
        }
    }
}

function validateAgents(project: LoadedProject, names: string[]): void {
    const configAgents = Object.keys(project.config.agents);
    for (const agent of names) {
        if (!(agent in project.config.agents)) {
            throw new EvalForgeError(
                `Unknown agent "${agent}". Configured agents: ${configAgents.join(", ")}.`,
            );
        }
    }
}

function validateTrials(trials: number): void {
    if (!Number.isInteger(trials) || trials < 1 || trials > 50) {
        throw new EvalForgeError("trials must be an integer between 1 and 50.");
    }
}

function quotaPauseReason(
    agent: string,
    runId: string,
    checkpointEnabled: boolean,
    details: { matched?: string; waitBudgetExhausted?: boolean; maxWaitSec?: number },
): RunPauseReason {
    const followUp = checkpointEnabled
        ? `Checkpoint saved; resume with: evalforge run --resume ${runId}`
        : `Run was not saved (--no-save); completed trials were kept in memory only.`;
    if (details.waitBudgetExhausted) {
        return {
            reason: "quota",
            agent,
            mode: "wait",
            waitBudgetExhausted: true,
            message: `Agent "${agent}" quota/rate limit did not recover within ${details.maxWaitSec ?? "?"}s. ${followUp}`,
        };
    }
    return {
        reason: "quota",
        agent,
        mode: "stop",
        message: `Agent "${agent}" hit a quota/rate limit${details.matched ? ` (matched "${details.matched}")` : ""}. ${followUp}`,
    };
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

    const runtime = resolveRuntimeDefaults(project.config);
    const concurrency = options.concurrency ?? runtime.concurrency;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
        throw new EvalForgeError("concurrency must be an integer between 1 and 32.");
    }
    if (options.timeoutSec !== undefined && !(options.timeoutSec > 0)) {
        throw new EvalForgeError("timeout must be a positive number of seconds.");
    }
    if (
        options.limitTasks !== undefined &&
        (!Number.isInteger(options.limitTasks) || options.limitTasks < 1)
    ) {
        throw new EvalForgeError("limitTasks must be a positive integer number of tasks.");
    }
    if (options.resumeRunId !== undefined) {
        const conflicting = [
            options.agentNames && options.agentNames.length > 0 ? "agentNames" : null,
            options.taskIds && options.taskIds.length > 0 ? "taskIds" : null,
            options.tags && options.tags.length > 0 ? "tags" : null,
            options.trials !== undefined ? "trials" : null,
        ].filter((item): item is string => item !== null);
        if (conflicting.length > 0) {
            throw new EvalForgeError(
                `Cannot combine resumeRunId with ${conflicting.join(", ")}: a resumed run uses its saved plan.`,
            );
        }
    }

    const checkpointEnabled = Boolean(options.checkpoint || options.resumeRunId);
    const invocationStartedMs = Date.now();
    const agentGates = new Map<string, AsyncGate>();

    let tasks: LoadedTask[];
    let selectedAgents: string[];
    let trials: number;
    let runId: string;
    let startedAt: string;
    let plan: RunPlan;
    let manifest: RunManifest;
    let results: TrialResult[] = [];
    let deferred: TrialResult[] = [];
    let resumedTimes = 0;
    let previousActiveMs = 0;
    const resumed = options.resumeRunId !== undefined;

    if (options.resumeRunId !== undefined) {
        const stored = await loadCheckpoint(project.runsDir, options.resumeRunId);
        selectedAgents = [...stored.plan.agents];
        validateAgents(project, selectedAgents);
        trials = stored.plan.trialsPerTask;
        validateTrials(trials);
        const byId = new Map(project.tasks.map((loaded) => [loaded.task.id, loaded]));
        const missing = stored.plan.tasks
            .filter((task) => !byId.has(task.id))
            .map((task) => task.id);
        if (missing.length > 0) {
            throw new EvalForgeError(
                `Cannot resume run "${stored.runId}": task(s) no longer exist in the project: ${missing.join(", ")}.`,
            );
        }
        tasks = stored.plan.tasks.map((task) => byId.get(task.id)!);
        manifest = await buildRunManifest(project, tasks, {
            agentNames: selectedAgents,
            version: options.version,
        });
        const storedFingerprint = stored.manifest.suiteFingerprint;
        const currentFingerprint = manifest.suiteFingerprint;
        if (
            storedFingerprint &&
            currentFingerprint &&
            storedFingerprint !== currentFingerprint
        ) {
            throw new EvalForgeError(
                `Cannot resume run "${stored.runId}": the benchmark suite changed since the run started (suite fingerprint ${storedFingerprint.slice(0, 12)} → ${currentFingerprint.slice(0, 12)}). Start a new run instead.`,
            );
        }
        runId = stored.runId;
        startedAt = stored.startedAt;
        plan = stored.plan;
        results = [...stored.results];
        deferred = [...stored.deferred];
        resumedTimes = stored.resumedTimes + 1;
        previousActiveMs = stored.activeDurationMs;
    } else {
        const requestedAgents =
            options.agentNames && options.agentNames.length > 0 ? options.agentNames : configAgents;
        selectedAgents = [...new Set(requestedAgents)];
        validateAgents(project, selectedAgents);

        const taskIds = (options.taskIds ?? []).filter((id) => id.length > 0);
        const tags = (options.tags ?? []).filter((tag) => tag.length > 0);
        if (taskIds.length > 0) {
            const known = new Set(project.tasks.map((loaded) => loaded.task.id));
            const missing = taskIds.filter((id) => !known.has(id));
            if (missing.length > 0) {
                throw new EvalForgeError(`Unknown task id(s): ${missing.join(", ")}.`);
            }
        }
        tasks = project.tasks.filter(
            (loaded) =>
                (taskIds.length === 0 || taskIds.includes(loaded.task.id)) &&
                (tags.length === 0 || tags.some((tag) => loaded.task.tags.includes(tag))),
        );
        if (tasks.length === 0) {
            throw new EvalForgeError("No tasks matched the selected filters.");
        }
        trials = options.trials ?? runtime.trials;
        validateTrials(trials);
        manifest = await buildRunManifest(project, tasks, {
            agentNames: selectedAgents,
            version: options.version,
        });
        const started = new Date();
        runId = makeRunId(started);
        startedAt = started.toISOString();
        plan = {
            agents: [...selectedAgents],
            tasks: tasks.map((loaded) => ({
                id: loaded.task.id,
                name: loaded.task.name,
                tags: [...loaded.task.tags],
            })),
            trialsPerTask: trials,
        };
    }

    const adapters = new Map<string, AgentAdapter>(
        selectedAgents.map((name) => [name, createAdapter(name, project.config.agents[name])]),
    );
    const jobs: TrialJob[] = [];
    for (const loaded of tasks) {
        for (const agent of selectedAgents) {
            for (let trial = 1; trial <= trials; trial++) {
                jobs.push({
                    agent,
                    adapter: adapters.get(agent)!,
                    loaded,
                    trial,
                    index: jobs.length + 1,
                });
            }
        }
    }
    const totalTrials = jobs.length;
    const keyOf = (trial: Pick<TrialResult, "agent" | "taskId" | "trial">): string =>
        jobKey(trial.agent, trial.taskId, trial.trial);

    // Restored results are matched to the saved plan so stray or duplicate entries are ignored.
    const completedByKey = new Map<string, TrialResult>();
    for (const job of jobs) {
        const key = jobKey(job.agent, job.loaded.task.id, job.trial);
        const match = results.find((trial) => keyOf(trial) === key && trial.status !== "deferred");
        if (match) {
            completedByKey.set(key, match);
        }
    }
    results = jobs.flatMap((job) => {
        const match = completedByKey.get(jobKey(job.agent, job.loaded.task.id, job.trial));
        return match ? [match] : [];
    });

    const pendingJobs = jobs.filter(
        (job) => !completedByKey.has(jobKey(job.agent, job.loaded.task.id, job.trial)),
    );
    let selectedJobs = pendingJobs;
    if (options.limitTasks !== undefined) {
        const batchTaskIds = new Set<string>();
        for (const loaded of tasks) {
            if (pendingJobs.some((job) => job.loaded.task.id === loaded.task.id)) {
                batchTaskIds.add(loaded.task.id);
                if (batchTaskIds.size >= options.limitTasks) {
                    break;
                }
            }
        }
        selectedJobs = pendingJobs.filter((job) => batchTaskIds.has(job.loaded.task.id));
    }

    options.onProgress?.({
        type: "run:start",
        runId,
        totalTrials,
        agents: selectedAgents,
        tasks: tasks.map((loaded) => loaded.task.id),
        trials,
        ...(resumed ? { resumed: true, completedTrials: results.length } : {}),
    });

    let pauseReason: RunPauseReason | null = null;
    let checkpointQueue: Promise<void> = Promise.resolve();
    let checkpointError: unknown = null;

    const activeDurationMs = (): number =>
        previousActiveMs + Math.max(0, Date.now() - invocationStartedMs);

    const buildPauseInfo = (reason: RunPauseReason): RunPauseInfo => {
        const completed = results.length;
        return {
            ...reason,
            completedTrials: completed,
            totalTrials,
            remainingTrials: Math.max(0, totalTrials - completed),
            deferredTrials: deferred.length,
        };
    };

    const queueCheckpoint = (pause: RunPauseReason | null = pauseReason): Promise<void> => {
        if (!checkpointEnabled) {
            return Promise.resolve();
        }
        const snapshotPause = pause ? buildPauseInfo(pause) : null;
        const snapshot: RunCheckpoint = {
            version: 1,
            runId,
            startedAt,
            evalforgeVersion: options.version,
            plan,
            manifest,
            results: results.slice(),
            deferred: deferred.slice(),
            resumedTimes,
            activeDurationMs: activeDurationMs(),
            updatedAt: new Date().toISOString(),
            pause: snapshotPause,
        };
        checkpointQueue = checkpointQueue.then(async () => {
            if (checkpointError) {
                return;
            }
            try {
                await writeCheckpoint(project.runsDir, snapshot);
            } catch (error) {
                checkpointError = error;
            }
        });
        return checkpointQueue;
    };

    const gateFor = (agent: string): AsyncGate => {
        let gate = agentGates.get(agent);
        if (!gate) {
            gate = new AsyncGate();
            agentGates.set(agent, gate);
        }
        return gate;
    };

    const waitForQuota = async (
        job: TrialJob,
        policy: QuotaPolicyConfig,
    ): Promise<void> => {
        const release = await gateFor(job.agent).acquire();
        try {
            if (pauseReason) {
                return;
            }
            const cooldownMs = Math.max(0, Math.round(policy.cooldownSec * 1000));
            const maxWaitMs =
                policy.maxWaitSec !== undefined ? Math.round(policy.maxWaitSec * 1000) : null;
            let waitedMs = 0;
            let waitAttempt = 0;
            while (true) {
                if (pauseReason) {
                    return;
                }
                waitAttempt += 1;
                let delayMs = cooldownMs;
                if (maxWaitMs !== null) {
                    const remaining = maxWaitMs - waitedMs;
                    if (remaining <= 0) {
                        pauseReason = quotaPauseReason(job.agent, runId, checkpointEnabled, {
                            waitBudgetExhausted: true,
                            maxWaitSec: policy.maxWaitSec,
                        });
                        return;
                    }
                    delayMs = Math.min(delayMs, remaining);
                }
                if (delayMs <= 0 && !policy.probe && maxWaitMs === null) {
                    // Guarded by config validation; defensive fallback so we never hot-loop.
                    pauseReason = quotaPauseReason(job.agent, runId, checkpointEnabled, {
                        waitBudgetExhausted: true,
                    });
                    return;
                }
                options.onProgress?.({
                    type: "quota:wait",
                    index: job.index,
                    totalTrials,
                    agent: job.agent,
                    delayMs,
                    waitedMs,
                    attempt: waitAttempt,
                    hasProbe: Boolean(policy.probe),
                });
                const sleepStarted = Date.now();
                await sleep(delayMs);
                waitedMs += Math.max(0, Date.now() - sleepStarted);
                if (pauseReason) {
                    return;
                }
                if (maxWaitMs !== null && waitedMs >= maxWaitMs) {
                    pauseReason = quotaPauseReason(job.agent, runId, checkpointEnabled, {
                        waitBudgetExhausted: true,
                        maxWaitSec: policy.maxWaitSec,
                    });
                    return;
                }
                if (policy.probe) {
                    const probe = await runQuotaProbe(policy.probe, project.projectRoot);
                    if (!probe.ok) {
                        continue;
                    }
                }
                options.onProgress?.({
                    type: "quota:retry",
                    index: job.index,
                    totalTrials,
                    agent: job.agent,
                    attempt: waitAttempt,
                });
                return;
            }
        } finally {
            release();
        }
    };

    const runJob = async (job: TrialJob): Promise<void> => {
        if (pauseReason) {
            return;
        }
        const quotaPolicy = project.config.agents[job.agent]?.quota;
        while (true) {
            if (pauseReason) {
                return;
            }
            options.onProgress?.({
                type: "trial:start",
                index: job.index,
                totalTrials,
                agent: job.agent,
                taskId: job.loaded.task.id,
                taskName: job.loaded.task.name,
                trial: job.trial,
            });
            const execution = await executeTrial(job, options, (phase) => {
                options.onProgress?.({
                    type: "trial:phase",
                    index: job.index,
                    totalTrials,
                    agent: job.agent,
                    taskId: job.loaded.task.id,
                    taskName: job.loaded.task.name,
                    trial: job.trial,
                    phase,
                    phaseStartedAt: new Date().toISOString(),
                });
            });
            if (!execution.deferred) {
                completedByKey.set(keyOf(execution.result), execution.result);
                results.push(execution.result);
                await options.onTrialDone?.(execution.result);
                options.onProgress?.({
                    type: "trial:done",
                    index: job.index,
                    totalTrials,
                    trial: execution.result,
                });
                await queueCheckpoint();
                return;
            }
            const deferredInfo = execution.deferred;
            deferred.push(execution.result);
            options.onProgress?.({
                type: "trial:deferred",
                index: job.index,
                totalTrials,
                trial: execution.result,
                matched: deferredInfo.match.matched,
                context: deferredInfo.match.context,
                mode: deferredInfo.mode,
            });
            if (!quotaPolicy || quotaPolicy.mode === "stop") {
                if (!pauseReason) {
                    pauseReason = quotaPauseReason(job.agent, runId, checkpointEnabled, {
                        matched: deferredInfo.match.matched,
                    });
                }
                await queueCheckpoint();
                return;
            }
            await waitForQuota(job, quotaPolicy);
            if (pauseReason) {
                await queueCheckpoint();
                return;
            }
            // quota recovered: retry the same trial without marking it completed.
        }
    };

    await runPool(selectedJobs, concurrency, runJob);
    await checkpointQueue;
    if (checkpointError) {
        throw new EvalForgeError(
            `Could not write checkpoint for run "${runId}": ${(checkpointError as Error).message}`,
        );
    }

    const remainingTrials = totalTrials - completedByKey.size;
    if (remainingTrials > 0 && !pauseReason) {
        pauseReason = {
            reason: "limit",
            message: `Paused after processing ${options.limitTasks ?? "the selected"} task(s) with ${remainingTrials} trial(s) remaining.${
                checkpointEnabled
                    ? ` Checkpoint saved; resume with: evalforge run --resume ${runId}`
                    : " Run was not saved (--no-save)."
            }`,
        };
    }

    const finished = new Date();
    const durationMs = activeDurationMs();
    const scoredResults = jobs.flatMap((job) => {
        const match = completedByKey.get(jobKey(job.agent, job.loaded.task.id, job.trial));
        return match ? [match] : [];
    });
    const finalManifest = applyReportedAgentMetadata(manifest, [...scoredResults, ...deferred]);

    if (pauseReason) {
        const pause = buildPauseInfo(pauseReason);
        await queueCheckpoint(pauseReason);
        await checkpointQueue;
        if (checkpointError) {
            throw new EvalForgeError(
                `Could not write checkpoint for run "${runId}": ${(checkpointError as Error).message}`,
            );
        }
        const partial: RunResult = {
            id: runId,
            schemaVersion: 3,
            startedAt,
            finishedAt: finished.toISOString(),
            durationMs,
            evalforgeVersion: options.version,
            trialsPerTask: trials,
            concurrency,
            agents: selectedAgents,
            tasks: plan.tasks,
            manifest: finalManifest,
            results: scoredResults,
            summary: summarizeResults(scoredResults, durationMs),
            ...(deferred.length > 0 ? { deferredAttempts: deferred } : {}),
            ...(resumedTimes > 0 ? { resumedTimes } : {}),
            pause,
        };
        options.onProgress?.({ type: "run:paused", run: partial, pause });
        return partial;
    }

    const run: RunResult = {
        id: runId,
        schemaVersion: 3,
        startedAt,
        finishedAt: finished.toISOString(),
        durationMs,
        evalforgeVersion: options.version,
        trialsPerTask: trials,
        concurrency,
        agents: selectedAgents,
        tasks: plan.tasks,
        manifest: finalManifest,
        results: scoredResults,
        summary: summarizeResults(scoredResults, durationMs),
        ...(deferred.length > 0 ? { deferredAttempts: deferred } : {}),
        ...(resumedTimes > 0 ? { resumedTimes } : {}),
    };
    if (checkpointEnabled) {
        await deleteCheckpoint(project.runsDir, runId).catch(() => {});
    }
    options.onProgress?.({ type: "run:done", run });
    return run;
}
