import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
    configSchema,
    formatZodError,
    taskSchema,
    type EvalForgeConfig,
    type TaskDefinition,
} from "./schema.js";
import { EvalForgeError } from "../utils/errors.js";

export const CONFIG_FILE_NAMES = [
    "evalforge.config.yaml",
    "evalforge.config.yml",
    "evalforge.config.json",
] as const;

export interface LoadedTask {
    task: TaskDefinition;
    sourcePath: string;
    taskDir: string;
    repoDir: string;
    goldenPatchPath: string | null;
}

export interface LoadedProject {
    configPath: string;
    projectRoot: string;
    config: EvalForgeConfig;
    tasksDir: string;
    runsDir: string;
    tasks: LoadedTask[];
}

export function findConfigFile(cwd: string): string | null {
    for (const name of CONFIG_FILE_NAMES) {
        const candidate = path.join(cwd, name);
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
}

export async function loadProject(configPath: string): Promise<LoadedProject> {
    const resolvedConfigPath = path.resolve(configPath);
    let raw: string;
    try {
        raw = await readFile(resolvedConfigPath, "utf8");
    } catch (error) {
        throw new EvalForgeError(
            `Could not read config at ${resolvedConfigPath}: ${(error as Error).message}`,
        );
    }

    let data: unknown;
    try {
        data = parseYaml(raw);
    } catch (error) {
        throw new EvalForgeError(
            `Invalid YAML in ${path.basename(resolvedConfigPath)}: ${(error as Error).message}`,
        );
    }
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
        throw new EvalForgeError(
            `Config ${path.basename(resolvedConfigPath)} is empty or not an object.`,
        );
    }

    const configResult = configSchema.safeParse(data);
    if (!configResult.success) {
        throw new EvalForgeError(
            `Invalid config ${path.basename(resolvedConfigPath)}: ${formatZodError(configResult.error)}`,
        );
    }
    const config = configResult.data;
    const projectRoot = path.dirname(resolvedConfigPath);
    const tasksDir = path.resolve(projectRoot, config.tasksDir);
    const runsDir = path.resolve(projectRoot, config.runsDir);
    const tasks = await loadTasks(tasksDir, projectRoot);
    return { configPath: resolvedConfigPath, projectRoot, config, tasksDir, runsDir, tasks };
}

async function loadTasks(tasksDir: string, projectRoot: string): Promise<LoadedTask[]> {
    let entries: string[];
    try {
        entries = (await readdir(tasksDir))
            .filter((name) => /\.(ya?ml|json)$/i.test(name))
            .sort();
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
            throw new EvalForgeError(`Tasks directory not found: ${tasksDir}`);
        }
        throw error;
    }

    const tasks: LoadedTask[] = [];
    const seen = new Set<string>();

    for (const file of entries) {
        const sourcePath = path.join(tasksDir, file);
        const raw = await readFile(sourcePath, "utf8");
        let data: unknown;
        try {
            data = parseYaml(raw);
        } catch (error) {
            throw new EvalForgeError(`Invalid YAML in task ${file}: ${(error as Error).message}`);
        }
        if (data === null || typeof data !== "object" || Array.isArray(data)) {
            throw new EvalForgeError(`Task ${file} is empty or not an object.`);
        }
        const parsed = taskSchema.safeParse(data);
        if (!parsed.success) {
            throw new EvalForgeError(`Invalid task ${file}: ${formatZodError(parsed.error)}`);
        }
        const task = parsed.data;
        if (seen.has(task.id)) {
            throw new EvalForgeError(`Duplicate task id "${task.id}" (check ${file}).`);
        }
        seen.add(task.id);
        const taskDir = path.dirname(sourcePath);
        tasks.push({
            task,
            sourcePath,
            taskDir,
            repoDir: path.resolve(projectRoot, task.repo),
            goldenPatchPath: task.goldenPatch ? path.resolve(taskDir, task.goldenPatch) : null,
        });
    }
    return tasks;
}
