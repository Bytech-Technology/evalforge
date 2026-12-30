export { buildProgram, main } from "./cli.js";
export { getVersion } from "./version.js";
export {
    CONFIG_FILE_NAMES,
    findConfigFile,
    loadProject,
    type LoadedProject,
    type LoadedTask,
} from "./config/load.js";
export {
    agentConfigSchema,
    builtinAgentSchema,
    checkSchema,
    commandAgentSchema,
    configSchema,
    DEFAULT_QUOTA_PATTERN,
    DEFAULT_RUNTIME,
    formatZodError,
    isSafeRelativePathspec,
    openaiAgentSchema,
    pricingSchema,
    quotaPolicySchema,
    quotaProbeSchema,
    resolveRuntimeDefaults,
    taskSchema,
    type AgentConfig,
    type BuiltinAgentConfig,
    type CheckDefinition,
    type CommandAgentConfig,
    type EvalForgeConfig,
    type OpenAiAgentConfig,
    type PricingConfig,
    type QuotaPolicyConfig,
    type QuotaProbeConfig,
    type RuntimeDefaults,
    type TaskDefinition,
} from "./config/schema.js";
export { runSuite, type RunSuiteOptions, type RunnerEvent } from "./core/runner.js";
export {
    compileQuotaPattern,
    findQuotaMatch,
    quotaOutputText,
    runQuotaProbe,
    type QuotaMatch,
    type QuotaProbeResult,
} from "./core/quota.js";
export { computePassAtK, passAtK, summarizeResults } from "./core/stats.js";
export { summarizeCost, trialCost, type TrialCost } from "./core/cost.js";
export {
    commitBaseline,
    createSandbox,
    getDiffStats,
    restoreBaselinePaths,
    type DiffFileStat,
    type DiffStats,
    type DiffStatsOptions,
    type RestoreResult,
    type Sandbox,
    type SandboxOptions,
} from "./core/sandbox.js";
export {
    compareRuns,
    type AgentCompareRow,
    type AgentSideMetrics,
    type CompareMetrics,
    type RunComparison,
    type SuiteCompatibility,
    type TaskCompareRow,
    type TaskDefinitionChange,
} from "./core/compare.js";
export {
    applyReportedAgentMetadata,
    buildRunManifest,
    type BuildRunManifestOptions,
} from "./core/manifest.js";
export { verifyTasks, type VerifyTaskResult } from "./core/verify.js";
export {
    checkpointPath,
    deleteCheckpoint,
    getLatestResumableRun,
    getLatestRun,
    isSafeRunId,
    listResumableRuns,
    listRuns,
    loadCheckpoint,
    loadRun,
    runDir,
    saveRun,
    writeCheckpoint,
    writeFileAtomic,
    type ResumableRunInfo,
    type SavedRunInfo,
} from "./core/storage.js";
export { isDeferredTrial } from "./core/types.js";
export type {
    AgentSummary,
    CostCoverage,
    CostSummary,
    RunCheckpoint,
    RunManifest,
    RunManifestAgentInfo,
    RunManifestEnvironment,
    RunManifestLockfile,
    RunManifestRepo,
    RunManifestTask,
    RunPauseInfo,
    RunPauseReason,
    RunPlan,
    RunResult,
    RunSummary,
    TrialPhase,
    TrialResult,
    TrialTimings,
} from "./core/types.js";
export {
    createAdapter,
    executeTool,
    FILE_TOOL_DEFINITIONS,
    resolveInside,
    TOOL_NAMES,
} from "./adapters/index.js";
export type {
    AgentAdapter,
    AgentOutcome,
    AgentRunContext,
    CostSource,
    TokenUsage,
} from "./adapters/index.js";
export { renderReport } from "./report/html.js";
export { formatComparison } from "./report/compare.js";
export {
    buildConsoleLeaderboard,
    formatRunSummary,
    formatTrialLines,
    trialFailureReason,
} from "./report/console.js";
export { sampleProjectFiles, scaffoldProject, type ScaffoldFile } from "./scaffold.js";
export { EvalForgeError } from "./utils/errors.js";
export {
    formatCostCoverage,
    formatCostValue,
    formatDuration,
    formatPercent,
    formatTokens,
    formatUsd,
    formatUtc,
} from "./utils/format.js";
