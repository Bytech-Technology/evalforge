import { z } from "zod";

export const DEFAULT_RUNTIME = {
    trials: 1,
    concurrency: 2,
    timeoutSec: 300,
    setupTimeoutSec: 300,
    maxOutputChars: 20_000,
    linkNodeModules: true,
} as const;

export interface RuntimeDefaults {
    trials: number;
    concurrency: number;
    timeoutSec: number;
    setupTimeoutSec: number;
    maxOutputChars: number;
    linkNodeModules: boolean;
}

export function resolveRuntimeDefaults(config: EvalForgeConfig): RuntimeDefaults {
    return {
        trials: config.defaults?.trials ?? DEFAULT_RUNTIME.trials,
        concurrency: config.defaults?.concurrency ?? DEFAULT_RUNTIME.concurrency,
        timeoutSec: config.defaults?.timeoutSec ?? DEFAULT_RUNTIME.timeoutSec,
        setupTimeoutSec: config.defaults?.setupTimeoutSec ?? DEFAULT_RUNTIME.setupTimeoutSec,
        maxOutputChars: config.defaults?.maxOutputChars ?? DEFAULT_RUNTIME.maxOutputChars,
        linkNodeModules: config.sandbox?.linkNodeModules ?? DEFAULT_RUNTIME.linkNodeModules,
    };
}

export const checkSchema = z.object({
    name: z.string().min(1),
    command: z.string().min(1),
    timeoutSec: z.number().positive().optional(),
});
export type CheckDefinition = z.infer<typeof checkSchema>;

/** Un pathspec relativo seguro: sin rutas absolutas, sin ".." y sin tocar .git. */
export function isSafeRelativePathspec(value: string): boolean {
    if (value.trim().length === 0) {
        return false;
    }
    const normalized = value.replaceAll("\\", "/");
    if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
        return false;
    }
    const segments = normalized.split("/").filter((segment) => segment.length > 0);
    if (segments.length === 0) {
        return false;
    }
    // "protect: [*]" o un pathspec mágico de git (":(exclude)") podrían afectar archivos fuera del alcance.
    const first = segments[0];
    if (first === "*" || first === "**" || first.startsWith(":")) {
        return false;
    }
    return segments.every(
        (segment) => segment !== "." && segment !== ".." && segment !== ".git",
    );
}

export const taskSchema = z.object({
    id: z
        .string()
        .regex(/^[a-z0-9][a-z0-9_-]*$/, "use lowercase letters, digits, '-' or '_'"),
    name: z.string().min(1),
    description: z.string().default(""),
    repo: z.string().min(1).default("."),
    prompt: z.string().min(1),
    setup: z.array(z.string().min(1)).default([]),
    checks: z.array(checkSchema).min(1),
    timeoutSec: z.number().positive().optional(),
    tags: z.array(z.string().min(1)).default([]),
    goldenPatch: z.string().min(1).optional(),
    /** Rutas (relativas al repo) que se restauran al baseline antes de los checks y del diff. */
    protect: z
        .array(
            z
                .string()
                .min(1)
                .refine(isSafeRelativePathspec, "must be a relative path without '..' or .git"),
        )
        .default([]),
});
export type TaskDefinition = z.infer<typeof taskSchema>;

export const pricingSchema = z.object({
    inputPerMillion: z.number().nonnegative(),
    outputPerMillion: z.number().nonnegative(),
});
export type PricingConfig = z.infer<typeof pricingSchema>;

export const DEFAULT_QUOTA_PATTERN =
    "free[-_. ]?(?:usage[-_. ]?)?limit|quota|rate[ _-]?limit|too many requests|\\b429\\b";

/**
 * Optional command that EvalForge runs while waiting for a quota/rate limit to reset.
 * A probe is considered successful when it exits with code 0 before `timeoutSec`.
 */
export const quotaProbeSchema = z.object({
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    timeoutSec: z.number().positive().default(60),
});
export type QuotaProbeConfig = z.infer<typeof quotaProbeSchema>;

/**
 * Per-agent quota/rate-limit policy. When an agent fails and its output matches `pattern`,
 * the trial is deferred (never counted as FAIL): `stop` pauses the run so it can be resumed
 * later, `wait` runs `cooldownSec` + optional `probe` and retries the trial.
 */
export const quotaPolicySchema = z
    .object({
        pattern: z.string().min(1).default(DEFAULT_QUOTA_PATTERN),
        /** JavaScript regular expression flags; case-insensitive by default. */
        flags: z.string().default("i"),
        mode: z.enum(["stop", "wait"]).default("stop"),
        /** Seconds to wait before probing/retrying in `wait` mode. */
        cooldownSec: z.number().nonnegative().default(60),
        /** Optional cap on total time spent waiting in `wait` mode before pausing the run. */
        maxWaitSec: z.number().positive().optional(),
        probe: quotaProbeSchema.optional(),
    })
    .superRefine((value, ctx) => {
        try {
            new RegExp(value.pattern, value.flags);
        } catch (error) {
            ctx.addIssue({
                code: "custom",
                message: `invalid regular expression: ${(error as Error).message}`,
            });
        }
        if (
            value.mode === "wait" &&
            value.probe === undefined &&
            value.cooldownSec <= 0 &&
            value.maxWaitSec === undefined
        ) {
            ctx.addIssue({
                code: "custom",
                message:
                    'quota mode "wait" with cooldownSec 0 requires a probe or maxWaitSec so the retry loop cannot spin forever',
            });
        }
    });
export type QuotaPolicyConfig = z.infer<typeof quotaPolicySchema>;

const sharedAgentFields = {
    timeoutSec: z.number().positive().optional(),
    /** Optional quota/rate-limit policy (applies to every adapter). */
    quota: quotaPolicySchema.optional(),
};

export const commandAgentSchema = z.object({
    adapter: z.literal("command"),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    ...sharedAgentFields,
});
export type CommandAgentConfig = z.infer<typeof commandAgentSchema>;

export const openaiAgentSchema = z.object({
    adapter: z.literal("openai"),
    baseUrl: z.string().min(1).default("https://api.openai.com/v1"),
    apiKeyEnv: z.string().min(1).default("OPENAI_API_KEY"),
    model: z.string().min(1),
    maxSteps: z.number().int().positive().max(200).default(24),
    maxOutputTokens: z.number().int().positive().optional(),
    temperature: z.number().min(0).max(2).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    pricing: pricingSchema.optional(),
    ...sharedAgentFields,
});
export type OpenAiAgentConfig = z.infer<typeof openaiAgentSchema>;

export const builtinAgentSchema = z.object({
    adapter: z.enum(["oracle", "noop"]),
    ...sharedAgentFields,
});
export type BuiltinAgentConfig = z.infer<typeof builtinAgentSchema>;

export const agentConfigSchema = z.discriminatedUnion("adapter", [
    commandAgentSchema,
    openaiAgentSchema,
    builtinAgentSchema,
]);
export type AgentConfig = z.infer<typeof agentConfigSchema>;

export const configSchema = z.object({
    version: z.literal(1).default(1),
    tasksDir: z.string().min(1).default("tasks"),
    runsDir: z.string().min(1).default(".evalforge/runs"),
    defaults: z
        .object({
            trials: z.number().int().positive().max(50).optional(),
            concurrency: z.number().int().positive().max(32).optional(),
            timeoutSec: z.number().positive().optional(),
            setupTimeoutSec: z.number().positive().optional(),
            maxOutputChars: z.number().int().min(500).max(500_000).optional(),
        })
        .optional(),
    sandbox: z
        .object({
            linkNodeModules: z.boolean().optional(),
            exclude: z.array(z.string().min(1)).optional(),
        })
        .optional(),
    agents: z.record(z.string().min(1), agentConfigSchema),
});
export type EvalForgeConfig = z.infer<typeof configSchema>;

export function formatZodError(error: z.ZodError): string {
    return error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
}
