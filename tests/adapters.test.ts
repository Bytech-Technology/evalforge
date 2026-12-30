import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAdapter } from "../src/adapters/index.js";
import { renderCommandArgs } from "../src/adapters/command.js";
import { openaiAgentSchema, type OpenAiAgentConfig } from "../src/config/schema.js";
import type { AgentRunContext } from "../src/adapters/types.js";
import { tempDir, writeFiles } from "./helpers.js";

interface RecordedRequest {
    auth: string | undefined;
    body: {
        model: string;
        messages: Array<{ role: string; content: string | null; tool_call_id?: string }>;
        tools?: unknown[];
        [key: string]: unknown;
    };
}

interface MockServer {
    baseUrl: string;
    requests: RecordedRequest[];
    close(): Promise<void>;
}

async function startServer(
    handler: (request: RecordedRequest, response: ServerResponse, index: number) => void,
): Promise<MockServer> {
    const requests: RecordedRequest[] = [];
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        let raw = "";
        for await (const chunk of req) {
            raw += chunk as Buffer;
        }
        const recorded: RecordedRequest = {
            auth: req.headers.authorization,
            body: JSON.parse(raw) as RecordedRequest["body"],
        };
        requests.push(recorded);
        handler(recorded, res, requests.length);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        requests,
        close: async () => {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

function json(res: ServerResponse, status: number, payload: unknown): void {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(payload));
}

const servers: MockServer[] = [];
afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
});

function context(workdir: string, overrides: Partial<AgentRunContext> = {}): AgentRunContext {
    return {
        prompt: "Fix the bug in src/text.js",
        taskId: "fix-slugify",
        taskName: "Fix slugify",
        workdir,
        goldenPatchPath: null,
        timeoutMs: 15_000,
        trial: 1,
        ...overrides,
    };
}

function openAiConfig(overrides: Record<string, unknown>): OpenAiAgentConfig {
    return openaiAgentSchema.parse({
        adapter: "openai",
        model: "mock-model",
        apiKeyEnv: "EVALFORGE_TEST_KEY",
        ...overrides,
    });
}

describe("command adapter", () => {
    it("renders every placeholder in template args", () => {
        const rendered = renderCommandArgs(
            ["--prompt", "{prompt}", "--dir={workdir}", "{taskId}", "trial-{trial}"],
            context("/tmp/work", { prompt: "do it", taskId: "task-1", trial: 3 }),
        );
        expect(rendered).toEqual(["--prompt", "do it", "--dir=/tmp/work", "task-1", "trial-3"]);
    });

    it("runs the command with isolated env vars and captures the transcript", async () => {
        const workdir = await tempDir();
        const prompt = "Fix the bug & ship it";
        const adapter = createAdapter("cli", {
            adapter: "command",
            command: process.execPath,
            args: [
                "-e",
                "const fs = require('node:fs'); const out = [process.env.EVALFORGE_PROMPT, process.env.EVALFORGE_TASK_ID, process.env.EVALFORGE_TRIAL, process.argv[1]].join('|'); fs.writeFileSync('result.txt', out); console.log('done: ' + out);",
                "{prompt}",
            ],
        });

        const outcome = await adapter.run(context(workdir, { prompt, trial: 2 }));
        expect(outcome.status).toBe("completed");
        expect(outcome.exitCode).toBe(0);
        expect(outcome.transcript).toContain("done: Fix the bug & ship it|fix-slugify|2|Fix the bug & ship it");
        expect(await readFile(path.join(workdir, "result.txt"), "utf8")).toBe(
            "Fix the bug & ship it|fix-slugify|2|Fix the bug & ship it",
        );
    });

    it("reports non-zero exits as errors", async () => {
        const workdir = await tempDir();
        const adapter = createAdapter("failing", {
            adapter: "command",
            command: process.execPath,
            args: ["-e", "console.error('boom'); process.exit(3);"],
        });
        const outcome = await adapter.run(context(workdir));
        expect(outcome.status).toBe("error");
        expect(outcome.exitCode).toBe(3);
        expect(outcome.error).toMatch(/exited with code 3/);
        expect(outcome.transcript).toContain("boom");
        expect(outcome.outputTail).toBe("boom");
        expect(outcome.error).toContain("Output tail:\nboom");
    });

    it("keeps the tail of a long output so quota messages at the end stay visible", async () => {
        const workdir = await tempDir();
        const adapter = createAdapter("noisy", {
            adapter: "command",
            command: process.execPath,
            args: [
                "-e",
                // exitCode (not process.exit) lets Node flush the ~700 KB of stdout on POSIX pipes too.
                "const line = 'x'.repeat(120); for (let i = 0; i < 6000; i++) console.log(line); console.error('Error: Free usage limit reached (429)'); process.exitCode = 1;",
            ],
        });
        const outcome = await adapter.run(context(workdir));
        expect(outcome.status).toBe("error");
        expect(outcome.exitCode).toBe(1);
        // The transcript keeps head and tail around the truncation marker.
        expect(outcome.transcript).toContain("...[truncated]");
        expect(outcome.transcript).toContain("Error: Free usage limit reached (429)");
        // outputTail preserves the last 500 chars (preferring stderr) for quota detection.
        expect(outcome.outputTail).toContain("Error: Free usage limit reached (429)");
        expect(outcome.outputTail!.length).toBeLessThanOrEqual(504);
        expect(outcome.error).toContain("Free usage limit reached");
        // Successful outcomes do not need an outputTail.
        const ok = await createAdapter("ok", {
            adapter: "command",
            command: process.execPath,
            args: ["-e", "console.log('done')"],
        }).run(context(workdir));
        expect(ok.status).toBe("completed");
        expect(ok.outputTail).toBeUndefined();
    });

    it("kills long-running commands on timeout", async () => {
        const workdir = await tempDir();
        const adapter = createAdapter("slow", {
            adapter: "command",
            command: process.execPath,
            args: ["-e", "setTimeout(() => {}, 30_000);"],
        });
        const outcome = await adapter.run(context(workdir, { timeoutMs: 400 }));
        expect(outcome.status).toBe("timeout");
        expect(outcome.durationMs).toBeLessThan(10_000);
        expect(outcome.error).toMatch(/timed out/);
    });

    it("surfaces a missing executable as an error instead of throwing", async () => {
        const workdir = await tempDir();
        const adapter = createAdapter("missing", {
            adapter: "command",
            command: "definitely-not-a-real-binary-evalforge",
            args: [],
        });
        const outcome = await adapter.run(context(workdir));
        expect(outcome.status).toBe("error");
        expect(outcome.error).toMatch(/exited with code null|ENOENT/);
    });

    it("runs .cmd shims with prompts containing shell metacharacters on Windows", async (ctx) => {
        if (process.platform !== "win32") {
            ctx.skip();
            return;
        }
        const dir = await tempDir();
        await writeFiles(dir, {
            "echo-args.js": "process.stdout.write('args:' + process.argv.slice(2).join('|'));\n",
            "shim.cmd": '@echo off\r\nnode "%~dp0echo-args.js" %*\r\n',
        });
        const adapter = createAdapter("shim", {
            adapter: "command",
            command: path.join(dir, "shim.cmd"),
            args: ["{prompt}", "fixed"],
        });
        const outcome = await adapter.run(
            context(dir, { prompt: "Fix A & B <now> (careful!) \"quoted\"" }),
        );
        expect(outcome.status).toBe("completed");
        expect(outcome.transcript).toContain('args:Fix A & B <now> (careful!) "quoted"|fixed');
    });
});

describe("builtin adapters", () => {
    it("noop completes without touching the workspace", async () => {
        const dir = await tempDir();
        const outcome = await createAdapter("noop", { adapter: "noop" }).run(context(dir));
        expect(outcome.status).toBe("completed");
        expect(outcome.transcript).toContain("no changes applied");
    });

    it("oracle fails clearly when the task has no goldenPatch", async () => {
        const dir = await tempDir();
        const outcome = await createAdapter("oracle", { adapter: "oracle" }).run(context(dir));
        expect(outcome.status).toBe("error");
        expect(outcome.error).toMatch(/no goldenPatch/);
    });
});

describe("openai adapter", () => {
    it("runs the tool loop, accumulates usage and computes cost from pricing", async () => {
        const workdir = await tempDir();
        await writeFiles(workdir, { "README.md": "hello\n" });
        const server = await startServer((request, res, index) => {
            if (index === 1) {
                json(res, 200, {
                    choices: [
                        {
                            message: {
                                role: "assistant",
                                content: null,
                                tool_calls: [
                                    {
                                        id: "call_1",
                                        type: "function",
                                        function: {
                                            name: "write_file",
                                            arguments: JSON.stringify({
                                                path: "hello.txt",
                                                content: "hi there",
                                            }),
                                        },
                                    },
                                ],
                            },
                        },
                    ],
                    usage: { prompt_tokens: 1000, completion_tokens: 500 },
                });
            } else if (index === 2) {
                json(res, 200, {
                    choices: [
                        {
                            message: {
                                role: "assistant",
                                content: null,
                                tool_calls: [
                                    {
                                        id: "call_2",
                                        type: "function",
                                        function: {
                                            name: "read_file",
                                            arguments: JSON.stringify({ path: "hello.txt" }),
                                        },
                                    },
                                ],
                            },
                        },
                    ],
                    usage: { prompt_tokens: 2000, completion_tokens: 1000 },
                });
            } else {
                json(res, 200, {
                    model: "mock-model-2026-01",
                    system_fingerprint: "fp_test_123",
                    choices: [
                        { message: { role: "assistant", content: "Created hello.txt." } },
                    ],
                    usage: { prompt_tokens: 100, completion_tokens: 50 },
                });
            }
        });
        servers.push(server);
        process.env.EVALFORGE_TEST_KEY = "test-secret";
        try {
            const adapter = createAdapter(
                "mock",
                openAiConfig({
                    baseUrl: server.baseUrl,
                    model: "mock-model",
                    temperature: 0.2,
                    maxOutputTokens: 900,
                    pricing: { inputPerMillion: 2, outputPerMillion: 4 },
                }),
            );
            const outcome = await adapter.run(context(workdir));
            expect(outcome.status).toBe("completed");
            expect(outcome.tokens).toEqual({ inputTokens: 3100, outputTokens: 1550 });
            expect(outcome.costUsd).toBeCloseTo(0.0124, 8);
            expect(outcome.model).toBe("mock-model-2026-01");
            expect(outcome.modelFingerprint).toBe("fp_test_123");
            expect(outcome.transcript).toContain("tool write_file hello.txt (8 chars) -> ok");
            expect(outcome.transcript).toContain("tool read_file hello.txt -> ok");
            expect(outcome.transcript).toContain("[final] Created hello.txt.");
            expect(await readFile(path.join(workdir, "hello.txt"), "utf8")).toBe("hi there");

            expect(server.requests).toHaveLength(3);
            expect(server.requests[0].auth).toBe("Bearer test-secret");
            expect(server.requests[0].body.model).toBe("mock-model");
            expect(server.requests[0].body.temperature).toBe(0.2);
            expect(server.requests[0].body.max_tokens).toBe(900);
            expect(server.requests[0].body.tools).toHaveLength(4);
            expect(server.requests[1].body.messages[0].role).toBe("system");
            expect(server.requests[1].body.messages[1]).toMatchObject({
                role: "user",
                content: "Fix the bug in src/text.js",
            });
            expect(server.requests[1].body.messages[2].role).toBe("assistant");
            expect(server.requests[1].body.messages[3]).toMatchObject({
                role: "tool",
                tool_call_id: "call_1",
                content: "Wrote 8 chars to hello.txt.",
            });
            expect(server.requests[2].body.messages[4].role).toBe("assistant");
            expect(server.requests[2].body.messages[5]).toMatchObject({
                role: "tool",
                tool_call_id: "call_2",
                content: "hi there",
            });
        } finally {
            delete process.env.EVALFORGE_TEST_KEY;
        }
    });

    it("feeds tool errors back to the model instead of crashing", async () => {
        const workdir = await tempDir();
        const server = await startServer((_request, res, index) => {
            if (index === 1) {
                json(res, 200, {
                    choices: [
                        {
                            message: {
                                role: "assistant",
                                content: null,
                                tool_calls: [
                                    {
                                        id: "call_1",
                                        type: "function",
                                        function: {
                                            name: "read_file",
                                            arguments: JSON.stringify({ path: "../secret.txt" }),
                                        },
                                    },
                                    {
                                        id: "call_2",
                                        type: "function",
                                        function: {
                                            name: "write_file",
                                            arguments: JSON.stringify({
                                                path: ".git/config",
                                                content: "x",
                                            }),
                                        },
                                    },
                                    {
                                        id: "call_3",
                                        type: "function",
                                        function: { name: "write_file", arguments: "{not json" },
                                    },
                                ],
                            },
                        },
                    ],
                });
            } else {
                json(res, 200, {
                    choices: [{ message: { role: "assistant", content: "Sorry, stopping." } }],
                });
            }
        });
        servers.push(server);

        const adapter = createAdapter(
            "mock",
            openAiConfig({ baseUrl: server.baseUrl, apiKeyEnv: "EVALFORGE_UNSET_KEY" }),
        );
        const outcome = await adapter.run(context(workdir));
        expect(outcome.status).toBe("completed");
        const toolMessages = server.requests[1].body.messages.filter(
            (message) => message.role === "tool",
        );
        expect(toolMessages).toHaveLength(3);
        expect(toolMessages[0].content).toMatch(/escapes the sandbox/);
        expect(toolMessages[1].content).toMatch(/not allowed/);
        expect(server.requests[1].body.messages.some((m) => m.role === "assistant")).toBe(true);
        expect(outcome.transcript).toContain("-> error");
        // Sin API key configurada no se envía Authorization.
        expect(server.requests[0].auth).toBeUndefined();
    });

    it("returns a clear error for API failures and invalid responses", async () => {
        const workdir = await tempDir();
        const server = await startServer((_request, res, index) => {
            if (index === 1) {
                json(res, 401, { error: { message: "Invalid API key" } });
            } else if (index === 2) {
                res.statusCode = 200;
                res.end("not json at all");
            } else {
                json(res, 200, { choices: [] });
            }
        });
        servers.push(server);
        const adapter = createAdapter("mock", openAiConfig({ baseUrl: server.baseUrl }));

        const unauthorized = await adapter.run(context(workdir));
        expect(unauthorized.status).toBe("error");
        expect(unauthorized.error).toBe("API error 401: Invalid API key");

        const invalidJson = await adapter.run(context(workdir));
        expect(invalidJson.status).toBe("error");
        expect(invalidJson.error).toMatch(/invalid JSON/);

        const noChoices = await adapter.run(context(workdir));
        expect(noChoices.status).toBe("error");
        expect(noChoices.error).toMatch(/no choices/);
    });

    it("times out when the API does not answer before the deadline", async () => {
        const workdir = await tempDir();
        const server = await startServer((_request, res) => {
            const timer = setTimeout(() => {
                if (!res.writableEnded) {
                    json(res, 200, { choices: [{ message: { content: "too late" } }] });
                }
            }, 1500);
            res.on("close", () => clearTimeout(timer));
        });
        servers.push(server);
        const adapter = createAdapter("slow", openAiConfig({ baseUrl: server.baseUrl }));
        const outcome = await adapter.run(context(workdir, { timeoutMs: 300 }));
        expect(outcome.status).toBe("timeout");
        expect(outcome.error).toMatch(/timed out/);
        expect(outcome.durationMs).toBeLessThan(1400);
    });

    it("stops after maxSteps when the model never produces a final answer", async () => {
        const workdir = await tempDir();
        await writeFiles(workdir, { "a.txt": "a" });
        const server = await startServer((_request, res) => {
            json(res, 200, {
                choices: [
                    {
                        message: {
                            role: "assistant",
                            content: null,
                            tool_calls: [
                                {
                                    id: "loop",
                                    type: "function",
                                    function: { name: "list_files", arguments: "{}" },
                                },
                            ],
                        },
                    },
                ],
            });
        });
        servers.push(server);
        const adapter = createAdapter(
            "looper",
            openAiConfig({ baseUrl: server.baseUrl, maxSteps: 2 }),
        );
        const outcome = await adapter.run(context(workdir));
        expect(outcome.status).toBe("error");
        expect(outcome.error).toMatch(/maxSteps \(2\)/);
        expect(server.requests).toHaveLength(2);
    });
});
