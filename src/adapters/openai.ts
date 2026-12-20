import type { OpenAiAgentConfig } from "../config/schema.js";
import { formatDuration } from "../utils/format.js";
import { truncateText } from "../utils/process.js";
import { executeTool, FILE_TOOL_DEFINITIONS, TOOL_NAMES } from "./fs-tools.js";
import type { AgentAdapter, AgentOutcome, AgentRunContext } from "./types.js";

const SYSTEM_PROMPT = `You are a coding agent being evaluated on a repository task.

Rules:
- Work only inside the repository using the provided tools.
- Inspect the relevant files before editing them.
- Use write_file with the complete new file content (not a diff) and relative paths.
- Keep changes minimal and focused on the task.
- Do not touch .git or node_modules.
- When the task is complete, reply with a short summary of the changes and no tool calls.`;

interface ToolCall {
    id: string;
    type: "function";
    function: {
        name: string;
        arguments: string;
    };
}

interface ChatMessage {
    role: "system" | "user" | "assistant" | "tool";
    content: string | null;
    tool_calls?: ToolCall[];
    tool_call_id?: string;
}

interface ChatCompletionResponse {
    choices?: Array<{
        message?: {
            content?: string | null;
            tool_calls?: ToolCall[];
        };
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
    };
    model?: string;
    system_fingerprint?: string | null;
    error?: {
        message?: string;
    };
}

function computeCost(config: OpenAiAgentConfig, inputTokens: number, outputTokens: number): number | undefined {
    if (!config.pricing) {
        return undefined;
    }
    return (
        (inputTokens / 1_000_000) * config.pricing.inputPerMillion +
        (outputTokens / 1_000_000) * config.pricing.outputPerMillion
    );
}

function summarizeToolArgs(name: string, rawArgs: unknown): string {
    const args =
        rawArgs !== null && typeof rawArgs === "object" && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
    const filePath = typeof args.path === "string" ? args.path : "?";
    switch (name) {
        case "list_files":
            return filePath;
        case "read_file": {
            const start = typeof args.startLine === "number" ? args.startLine : undefined;
            const end = typeof args.endLine === "number" ? args.endLine : undefined;
            return start !== undefined || end !== undefined
                ? `${filePath}:${start ?? 1}-${end ?? "end"}`
                : filePath;
        }
        case "write_file": {
            const size = typeof args.content === "string" ? args.content.length : 0;
            return `${filePath} (${size} chars)`;
        }
        case "delete_file":
            return filePath;
        default:
            return truncateText(JSON.stringify(rawArgs ?? {}), 120).replace(/\s+/g, " ");
    }
}

function renderTranscriptEntry(step: number, text: string): string {
    return `[step ${step}] ${truncateText(text, 400).trim()}`;
}

export function createOpenAiAdapter(name: string, config: OpenAiAgentConfig): AgentAdapter {
    return {
        name,
        async run(ctx: AgentRunContext): Promise<AgentOutcome> {
            const startedAt = Date.now();
            const deadline = startedAt + ctx.timeoutMs;
            const transcript: string[] = [];
            let inputTokens = 0;
            let outputTokens = 0;
            let costUsd: number | undefined;
            let reportedModel: string | undefined;
            let modelFingerprint: string | undefined;

            const messages: ChatMessage[] = [
                { role: "system", content: SYSTEM_PROMPT },
                { role: "user", content: ctx.prompt },
            ];

            const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
            const headers: Record<string, string> = {
                "content-type": "application/json",
                ...config.headers,
            };
            const apiKey = process.env[config.apiKeyEnv]?.trim();
            if (apiKey) {
                headers.authorization = `Bearer ${apiKey}`;
            }

            const finish = (
                status: AgentOutcome["status"],
                extra: { error?: string; exitCode?: number | null } = {},
            ): AgentOutcome => {
                costUsd = computeCost(config, inputTokens, outputTokens);
                return {
                    status,
                    durationMs: Date.now() - startedAt,
                    exitCode: extra.exitCode,
                    tokens: { inputTokens, outputTokens },
                    ...(costUsd !== undefined ? { costUsd, costSource: "estimated" as const } : {}),
                    ...(reportedModel !== undefined ? { model: reportedModel } : {}),
                    ...(modelFingerprint !== undefined ? { modelFingerprint } : {}),
                    transcript: transcript.join("\n"),
                    ...(extra.error ? { error: extra.error } : {}),
                };
            };

            for (let step = 1; step <= config.maxSteps; step++) {
                const remaining = deadline - Date.now();
                if (remaining <= 0) {
                    return finish("timeout", {
                        error: `Agent timed out after ${formatDuration(ctx.timeoutMs)}.`,
                    });
                }

                const body: Record<string, unknown> = {
                    model: config.model,
                    messages,
                    tools: FILE_TOOL_DEFINITIONS,
                    tool_choice: "auto",
                };
                if (config.temperature !== undefined) {
                    body.temperature = config.temperature;
                }
                if (config.maxOutputTokens !== undefined) {
                    body.max_tokens = config.maxOutputTokens;
                }

                let response: Response;
                try {
                    response = await fetch(url, {
                        method: "POST",
                        headers,
                        body: JSON.stringify(body),
                        signal: AbortSignal.timeout(remaining),
                    });
                } catch (error) {
                    const err = error as Error & { cause?: unknown };
                    if (err.name === "TimeoutError" || err.name === "AbortError") {
                        return finish("timeout", {
                            error: `Agent timed out after ${formatDuration(ctx.timeoutMs)}.`,
                        });
                    }
                    const cause = err.cause instanceof Error ? `: ${err.cause.message}` : "";
                    return finish("error", { error: `Request failed: ${err.message}${cause}` });
                }

                const text = await response.text();
                if (!response.ok) {
                    let detail = text.slice(0, 300).replace(/\s+/g, " ").trim();
                    try {
                        const parsed = JSON.parse(text) as ChatCompletionResponse;
                        if (parsed.error?.message) {
                            detail = parsed.error.message.slice(0, 300);
                        }
                    } catch {
                        // La respuesta de error no es JSON; se usa el texto crudo recortado.
                    }
                    return finish("error", { error: `API error ${response.status}: ${detail}` });
                }

                let data: ChatCompletionResponse;
                try {
                    data = JSON.parse(text) as ChatCompletionResponse;
                } catch {
                    return finish("error", { error: "API returned invalid JSON." });
                }

                if (typeof data.model === "string" && data.model.trim()) {
                    reportedModel = data.model.trim();
                }
                if (typeof data.system_fingerprint === "string" && data.system_fingerprint.trim()) {
                    modelFingerprint = data.system_fingerprint.trim();
                }

                if (typeof data.usage?.prompt_tokens === "number") {
                    inputTokens += data.usage.prompt_tokens;
                }
                if (typeof data.usage?.completion_tokens === "number") {
                    outputTokens += data.usage.completion_tokens;
                }

                const message = data.choices?.[0]?.message;
                if (!message) {
                    return finish("error", { error: "API response has no choices[0].message." });
                }

                const toolCalls = message.tool_calls ?? [];
                const content = message.content ?? "";

                if (content.trim()) {
                    transcript.push(renderTranscriptEntry(step, `assistant: ${content}`));
                }

                if (toolCalls.length === 0) {
                    if (content.trim()) {
                        transcript.push(`[final] ${truncateText(content.trim(), 2000)}`);
                    }
                    return finish("completed");
                }

                messages.push({
                    role: "assistant",
                    content: message.content ?? null,
                    tool_calls: toolCalls,
                });

                for (const call of toolCalls) {
                    const toolName = call.function?.name ?? "";
                    const rawArguments = call.function?.arguments ?? "";
                    let parsedArgs: unknown = {};
                    let parseError: string | null = null;
                    try {
                        parsedArgs = rawArguments.trim() ? (JSON.parse(rawArguments) as unknown) : {};
                    } catch {
                        parseError = "Tool arguments are not valid JSON.";
                    }

                    if (parseError) {
                        transcript.push(
                            renderTranscriptEntry(step, `tool ${toolName} -> error: ${parseError}`),
                        );
                        messages.push({
                            role: "tool",
                            tool_call_id: call.id,
                            content: `Error: ${parseError}`,
                        });
                        continue;
                    }

                    if (!TOOL_NAMES.has(toolName)) {
                        transcript.push(
                            renderTranscriptEntry(step, `tool ${toolName} -> error: unknown tool`),
                        );
                        messages.push({
                            role: "tool",
                            tool_call_id: call.id,
                            content: `Error: unknown tool "${toolName}". Available tools: list_files, read_file, write_file, delete_file.`,
                        });
                        continue;
                    }

                    const result = await executeTool(ctx.workdir, toolName, parsedArgs);
                    const summary = summarizeToolArgs(toolName, parsedArgs);
                    transcript.push(
                        renderTranscriptEntry(
                            step,
                            `tool ${toolName} ${summary} -> ${result.isError ? "error" : "ok"}`,
                        ),
                    );
                    messages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: result.content,
                    });
                }
            }

            return finish("error", {
                error: `Agent exceeded maxSteps (${config.maxSteps}) without a final answer.`,
            });
        },
    };
}
