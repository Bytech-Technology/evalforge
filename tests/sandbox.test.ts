import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    commitBaseline,
    createSandbox,
    getDiffStats,
    restoreBaselinePaths,
} from "../src/core/sandbox.js";
import { runFile } from "../src/utils/process.js";
import { tempDir, writeFiles } from "./helpers.js";

async function makeRepo(): Promise<string> {
    const repo = await tempDir();
    await writeFiles(repo, {
        "src/app.js": "export const answer = 42;\n",
        "test/app.test.js": "// test original\n",
        "README.md": "# Repo\n",
        ".env": "SECRET=super-secret\n",
        ".env.local": "SECRET=local\n",
        ".env.production": "SECRET=prod\n",
        ".env.example": "SECRET=changeme\n",
        "src/.env": "SECRET=nested\n",
        "node_modules/pkg/index.js": "module.exports = 1;\n",
        ".git/HEAD": "ref: refs/heads/main\n",
        ".evalforge/runs/old.json": "{}\n",
    });
    return repo;
}

describe("createSandbox", () => {
    it("copies the repo without secrets, vcs metadata or node_modules and creates a git baseline", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
        try {
            expect(sandbox.dir).not.toBe(repo);
            expect(existsSync(path.join(sandbox.dir, "src", "app.js"))).toBe(true);
            expect(existsSync(path.join(sandbox.dir, ".env.example"))).toBe(true);

            for (const excluded of [
                ".env",
                ".env.local",
                ".env.production",
                path.join("src", ".env"),
                "node_modules",
                ".evalforge",
            ]) {
                expect(existsSync(path.join(sandbox.dir, excluded))).toBe(false);
            }

            // .git se recrea limpio con un único commit baseline.
            const head = await runFile("git", ["rev-parse", "HEAD"], { cwd: sandbox.dir });
            expect(head.exitCode).toBe(0);
            expect(sandbox.baselineSha).toBe(head.stdout.trim());
            const log = await runFile("git", ["log", "--format=%s"], { cwd: sandbox.dir });
            expect(log.stdout.trim()).toBe("evalforge baseline");

            const diff = await getDiffStats(sandbox.dir, sandbox.baselineSha);
            expect(diff).toMatchObject({ filesChanged: 0, insertions: 0, deletions: 0, files: [] });
        } finally {
            await sandbox.cleanup();
        }
        expect(existsSync(sandbox.dir)).toBe(false);
        // El repo original queda intacto.
        expect(existsSync(path.join(repo, ".env"))).toBe(true);
    });

    it("links an existing node_modules into the sandbox without copying or deleting the original", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: true });
        try {
            expect(
                await readFile(path.join(sandbox.dir, "node_modules", "pkg", "index.js"), "utf8"),
            ).toBe("module.exports = 1;\n");
            // node_modules enlazado no debe aparecer en el diff.
            await writeFile(path.join(sandbox.dir, "src", "app.js"), "export const answer = 43;\n", "utf8");
            const diff = await getDiffStats(sandbox.dir, sandbox.baselineSha);
            expect(diff?.files.map((file) => file.path)).toEqual(["src/app.js"]);
        } finally {
            await sandbox.cleanup();
        }
        expect(existsSync(path.join(repo, "node_modules", "pkg", "index.js"))).toBe(true);
        expect(existsSync(sandbox.dir)).toBe(false);
    });

    it("excludes configured paths inside the repo", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({
            repoDir: repo,
            linkNodeModules: false,
            excludePaths: [path.join(repo, "test")],
        });
        try {
            expect(existsSync(path.join(sandbox.dir, "test"))).toBe(false);
            expect(existsSync(path.join(sandbox.dir, "src", "app.js"))).toBe(true);
        } finally {
            await sandbox.cleanup();
        }
    });

    it("fails for a missing repository directory", async () => {
        const missing = path.join(await tempDir(), "nope");
        await expect(createSandbox({ repoDir: missing })).rejects.toThrow(/Repository directory not found/);
    });
});

describe("diff stats and baseline restore", () => {
    it("measures modifications, additions, deletions and binary files against the baseline", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
        try {
            await writeFile(
                path.join(sandbox.dir, "src", "app.js"),
                "export const answer = 43;\nexport const extra = true;\n",
            );
            await writeFile(path.join(sandbox.dir, "src", "new.txt"), "a\nb\nc\n", "utf8");
            await rm(path.join(sandbox.dir, "README.md"));
            await writeFile(path.join(sandbox.dir, "logo.bin"), Buffer.from([0, 1, 2, 0, 3]));

            const diff = await getDiffStats(sandbox.dir, sandbox.baselineSha);
            expect(diff).not.toBeNull();
            const byPath = new Map(diff!.files.map((file) => [file.path, file]));
            expect(byPath.get("src/app.js")).toMatchObject({ insertions: 2, deletions: 1, binary: false });
            expect(byPath.get("src/new.txt")).toMatchObject({ insertions: 3, deletions: 0 });
            expect(byPath.get("README.md")).toMatchObject({ insertions: 0, deletions: 1 });
            expect(byPath.get("logo.bin")).toMatchObject({ binary: true, insertions: 0, deletions: 0 });
            expect(diff).toMatchObject({ filesChanged: 4, insertions: 5, deletions: 2 });
        } finally {
            await sandbox.cleanup();
        }
    });

    it("restores protected paths even after the agent commits its changes", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
        try {
            // El agente rompe el test, agrega un archivo nuevo en la carpeta protegida y commitea.
            await writeFile(path.join(sandbox.dir, "test", "app.test.js"), "// hackeado\n", "utf8");
            await writeFile(path.join(sandbox.dir, "test", "extra.test.js"), "// nuevo\n", "utf8");
            await writeFile(path.join(sandbox.dir, "src", "app.js"), "export const answer = 0;\n", "utf8");
            await runFile("git", ["add", "-A"], { cwd: sandbox.dir });
            await runFile("git", ["commit", "-q", "-m", "agent commit"], { cwd: sandbox.dir });

            const restored = await restoreBaselinePaths(sandbox.dir, sandbox.baselineSha, ["test"]);
            expect(restored).toEqual({ ok: true, output: "" });
            expect(await readFile(path.join(sandbox.dir, "test", "app.test.js"), "utf8")).toBe(
                "// test original\n",
            );
            expect(existsSync(path.join(sandbox.dir, "test", "extra.test.js"))).toBe(false);

            // El cambio legítimo en src/ se conserva y el diff se mide contra el baseline, no contra HEAD.
            expect(await readFile(path.join(sandbox.dir, "src", "app.js"), "utf8")).toBe(
                "export const answer = 0;\n",
            );
            const diff = await getDiffStats(sandbox.dir, sandbox.baselineSha);
            expect(diff?.files.map((file) => file.path)).toEqual(["src/app.js"]);
        } finally {
            await sandbox.cleanup();
        }
    });

    it("handles protected paths that only contain untracked files", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
        try {
            await mkdir(path.join(sandbox.dir, "e2e"), { recursive: true });
            await writeFile(path.join(sandbox.dir, "e2e", "new.test.js"), "// nuevo\n", "utf8");
            const restored = await restoreBaselinePaths(sandbox.dir, sandbox.baselineSha, ["e2e"]);
            expect(restored.ok).toBe(true);
            expect(existsSync(path.join(sandbox.dir, "e2e", "new.test.js"))).toBe(false);
        } finally {
            await sandbox.cleanup();
        }
    });

    it("restores a mix of existing and new protected paths in one call", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
        try {
            await writeFile(path.join(sandbox.dir, "test", "app.test.js"), "// hack\n", "utf8");
            await writeFile(path.join(sandbox.dir, "src", "app.js"), "export const answer = 0;\n", "utf8");
            await mkdir(path.join(sandbox.dir, "e2e"), { recursive: true });
            await writeFile(path.join(sandbox.dir, "e2e", "new.test.js"), "// new\n", "utf8");

            const restored = await restoreBaselinePaths(sandbox.dir, sandbox.baselineSha, [
                "test",
                "e2e",
                "missing-dir",
            ]);
            expect(restored).toEqual({ ok: true, output: "" });
            expect(await readFile(path.join(sandbox.dir, "test", "app.test.js"), "utf8")).toBe(
                "// test original\n",
            );
            expect(await readFile(path.join(sandbox.dir, "src", "app.js"), "utf8")).toBe(
                "export const answer = 0;\n",
            );
            expect(existsSync(path.join(sandbox.dir, "e2e", "new.test.js"))).toBe(false);
        } finally {
            await sandbox.cleanup();
        }
    });

    it("fails clearly when protected paths cannot be restored because there is no git repo", async () => {
        const dir = await tempDir();
        await writeFile(path.join(dir, "file.txt"), "x", "utf8");
        const restored = await restoreBaselinePaths(dir, null, ["test"]);
        expect(restored.ok).toBe(false);
        expect(restored.output).toMatch(/not a git repository/);
    });

    it("commitBaseline can be called again after setup to move the baseline forward", async () => {
        const repo = await makeRepo();
        const sandbox = await createSandbox({ repoDir: repo, linkNodeModules: false });
        try {
            await writeFile(path.join(sandbox.dir, "generated.txt"), "from setup\n", "utf8");
            const next = await commitBaseline(sandbox.dir);
            expect(next).not.toBeNull();
            expect(next).not.toBe(sandbox.baselineSha);
            // Lo generado por setup pasa a formar parte del baseline: no ensucia el diff.
            const diff = await getDiffStats(sandbox.dir, next);
            expect(diff).toMatchObject({ filesChanged: 0, insertions: 0, deletions: 0 });
        } finally {
            await sandbox.cleanup();
        }
    });
});
