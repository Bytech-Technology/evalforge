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
    DEFAULT_RUNTIME,
    formatZodError,
    isSafeRelativePathspec,
    openaiAgentSchema,
    pricingSchema,
    resolveRuntimeDefaults,
    taskSchema,
    type AgentConfig,
    type BuiltinAgentConfig,
    type CheckDefinition,
    type CommandAgentConfig,
    type EvalForgeConfig,
    type OpenAiAgentConfig,
    type PricingConfig,
    type RuntimeDefaults,
    type TaskDefinition,
} from "./config/schema.js";
export { runSuite, type RunSuiteOptions, type RunnerEvent } from "./core/runner.js";
export { computePassAtK, passAtK, summarizeResults } from "./core/stats.js";
export {
    commitBaseline,
    createSandbox,
    getDiffStats,
    restoreBaselinePaths,
    type DiffFileStat,
    type DiffStats,
    type RestoreResult,
    type Sandbox,
    type SandboxOptions,
} from "./core/sandbox.js";
export {
    getLatestRun,
    isSafeRunId,
    listRuns,
    loadRun,
    runDir,
    saveRun,
    writeFileAtomic,
    type SavedRunInfo,
} from "./core/storage.js";
export type {
    AgentSummary,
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
    TokenUsage,
} from "./adapters/index.js";
export { renderReport } from "./report/html.js";
export {
    buildConsoleLeaderboard,
    formatRunSummary,
    formatTrialLines,
    trialFailureReason,
} from "./report/console.js";
export { sampleProjectFiles, scaffoldProject, type ScaffoldFile } from "./scaffold.js";
export { EvalForgeError } from "./utils/errors.js";
export { formatDuration, formatPercent, formatTokens, formatUsd, formatUtc } from "./utils/format.js";
