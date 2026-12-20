import type { AgentConfig } from "../config/schema.js";
import { createOracleAdapter, createNoopAdapter } from "./builtin.js";
import { createCommandAdapter } from "./command.js";
import { createOpenAiAdapter } from "./openai.js";
import type { AgentAdapter } from "./types.js";

export function createAdapter(name: string, config: AgentConfig): AgentAdapter {
    switch (config.adapter) {
        case "command":
            return createCommandAdapter(name, config);
        case "openai":
            return createOpenAiAdapter(name, config);
        case "oracle":
            return createOracleAdapter(name);
        case "noop":
            return createNoopAdapter(name);
    }
}

export type {
    AgentAdapter,
    AgentOutcome,
    AgentRunContext,
    CostSource,
    TokenUsage,
} from "./types.js";
export { executeTool, FILE_TOOL_DEFINITIONS, resolveInside, TOOL_NAMES } from "./fs-tools.js";
