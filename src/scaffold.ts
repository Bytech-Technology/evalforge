import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { CONFIG_FILE_NAMES } from "./config/load.js";
import { EvalForgeError } from "./utils/errors.js";

export interface ScaffoldFile {
    /** Ruta relativa al directorio del proyecto, siempre con "/". */
    path: string;
    content: string;
}

const CONFIG_YAML = `version: 1

# Folder with task definitions (one YAML/JSON file per task).
tasksDir: tasks
# Folder where runs and their HTML reports are stored.
runsDir: .evalforge/runs

defaults:
  trials: 1
  concurrency: 2
  timeoutSec: 120
  setupTimeoutSec: 300

sandbox:
  # Symlink the repo's node_modules into the sandbox to avoid reinstalling dependencies.
  linkNodeModules: true

agents:
  # Applies each task's golden patch. Proves the benchmark is solvable.
  oracle:
    adapter: oracle

  # Does nothing. Proves the checks fail on an untouched repository.
  noop:
    adapter: noop
`;

const APP_PACKAGE_JSON = `{
  "name": "evalforge-sample-app",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test"
  }
}
`;

const APP_TEXT_JS = `export function slugify(text) {
    return String(text)
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-");
}

export function initials(name) {
    return String(name)
        .trim()
        .split(/\\s+/)
        .map((part) => part[0])
        .join("")
        .toUpperCase();
}
`;

const APP_TEST_JS = `import test from "node:test";
import assert from "node:assert/strict";
import { slugify, initials } from "../src/text.js";

test("slugify trims leading and trailing dashes", () => {
    assert.equal(slugify("  Hello, World!  "), "hello-world");
    assert.equal(slugify("---"), "");
    assert.equal(slugify("Eval Forge 2026"), "eval-forge-2026");
});

test("initials picks the first letter of every word", () => {
    assert.equal(initials("ana maria lopez"), "AML");
});
`;

const TASK_YAML = `id: fix-slugify
name: slugify without leading or trailing dashes
description: >-
  A small helper module produces slugs with leftover dashes at both ends.
  Fix the implementation so the existing test suite passes.
repo: app
prompt: |
  The repository in app/ is a small Node.js package. Its test suite is failing
  because slugify() in src/text.js leaves leading and trailing dashes:
  slugify("  Hello, World!  ") returns "-hello-world-" instead of "hello-world"
  and slugify("---") returns "-" instead of "".

  Fix src/text.js so every test in test/text.test.js passes. Keep the change
  minimal and do not edit the tests.
checks:
  - name: tests
    command: npm test
# Paths restored to the baseline before checks run and before the diff is computed:
# even if the agent edits the tests, it is graded against the original ones.
protect:
  - test
goldenPatch: fix-slugify.patch
tags: [sample, bugfix, javascript]
`;

const TASK_PATCH = [
    "diff --git a/src/text.js b/src/text.js",
    "--- a/src/text.js",
    "+++ b/src/text.js",
    "@@ -1,8 +1,9 @@",
    " export function slugify(text) {",
    "     return String(text)",
    "         .toLowerCase()",
    "         .trim()",
    '-        .replace(/[^a-z0-9]+/g, "-");',
    '+        .replace(/[^a-z0-9]+/g, "-")',
    '+        .replace(/^-+|-+$/g, "");',
    " }",
    " ",
    " export function initials(name) {",
    "",
].join("\n");

const PROJECT_README = `# EvalForge sample project

This project was scaffolded by \`evalforge init\`. It contains a tiny buggy Node.js
package (\`app/\`) and one benchmark task (\`tasks/fix-slugify.yaml\`).

## Try it

\`\`\`bash
# Validate the configuration and tasks
evalforge validate

# Run the sample task with the built-in oracle (applies the golden patch) and noop (does nothing)
evalforge run

# List saved runs
evalforge runs

# Re-open the HTML report of the latest run
evalforge report --open
\`\`\`

The first run uses no API keys: \`oracle\` should pass and \`noop\` should fail. That
proves the task is solvable and that the checks catch an untouched repository.

## Add a real agent

Edit \`evalforge.config.yaml\` and add an OpenAI-compatible agent, for example with
OpenRouter:

\`\`\`yaml
agents:
  oracle:
    adapter: oracle
  noop:
    adapter: noop
  openrouter-sonnet:
    adapter: openai
    baseUrl: https://openrouter.ai/api/v1
    apiKeyEnv: OPENROUTER_API_KEY
    model: anthropic/claude-sonnet-4.5
    maxSteps: 30
    pricing:
      inputPerMillion: 3
      outputPerMillion: 15
\`\`\`

Set the key in your environment and run \`evalforge run -a openrouter-sonnet\`.

You can also wrap any CLI coding agent (OpenCode, Claude Code, Codex, etc.) with
the \`command\` adapter. See the EvalForge documentation for the full reference.
`;

const GITIGNORE = `.evalforge/
node_modules/
*.log
`;

export function sampleProjectFiles(): ScaffoldFile[] {
    return [
        { path: "evalforge.config.yaml", content: CONFIG_YAML },
        { path: ".gitignore", content: GITIGNORE },
        { path: "README.md", content: PROJECT_README },
        { path: "app/package.json", content: APP_PACKAGE_JSON },
        { path: "app/src/text.js", content: APP_TEXT_JS },
        { path: "app/test/text.test.js", content: APP_TEST_JS },
        { path: "tasks/fix-slugify.yaml", content: TASK_YAML },
        { path: "tasks/fix-slugify.patch", content: TASK_PATCH },
    ];
}

/**
 * Crea un proyecto EvalForge de ejemplo que funciona sin API keys.
 * Nunca pisa archivos existentes: si algo ya existe, falla antes de escribir.
 */
export async function scaffoldProject(targetDir: string): Promise<string[]> {
    const root = path.resolve(targetDir);
    if (CONFIG_FILE_NAMES.some((name) => existsSync(path.join(root, name)))) {
        throw new EvalForgeError(
            `An EvalForge project already exists in ${root}. Delete it or choose another directory.`,
        );
    }

    const files = sampleProjectFiles();
    const conflicts = files
        .map((file) => path.join(root, file.path))
        .filter((destination) => existsSync(destination));
    if (conflicts.length > 0) {
        const list = conflicts.map((item) => path.relative(root, item)).join(", ");
        throw new EvalForgeError(
            `Refusing to overwrite existing files in ${root}: ${list}. Choose an empty directory.`,
        );
    }

    const created: string[] = [];
    for (const file of files) {
        const destination = path.join(root, file.path);
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, file.content, { encoding: "utf8", flag: "wx" });
        created.push(destination);
    }
    return created;
}
