import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "../src/config/load.js";
import { sampleProjectFiles, scaffoldProject } from "../src/scaffold.js";
import { tempDir } from "./helpers.js";

describe("scaffoldProject", () => {
    it("creates a sample project that loads as a valid EvalForge project", async () => {
        const target = path.join(await tempDir(), "sample");
        const created = await scaffoldProject(target);
        expect(created).toHaveLength(sampleProjectFiles().length);
        for (const file of sampleProjectFiles()) {
            expect(existsSync(path.join(target, file.path))).toBe(true);
        }

        const project = await loadProject(path.join(target, "evalforge.config.yaml"));
        expect(Object.keys(project.config.agents)).toEqual(["oracle", "noop"]);
        expect(project.tasks).toHaveLength(1);
        const loaded = project.tasks[0];
        expect(loaded.task.id).toBe("fix-slugify");
        expect(loaded.task.protect).toEqual(["test"]);
        expect(loaded.task.checks).toEqual([{ name: "tests", command: "npm test" }]);
        expect(loaded.goldenPatchPath).toBe(path.join(target, "tasks", "fix-slugify.patch"));
        expect(existsSync(loaded.goldenPatchPath!)).toBe(true);
        expect(existsSync(loaded.repoDir)).toBe(true);

        // El JS de ejemplo debe conservar los backslashes de la regex (\s+).
        const textJs = await readFile(path.join(target, "app", "src", "text.js"), "utf8");
        expect(textJs).toContain(".split(/\\s+/)");
        expect(textJs).not.toContain(".replace(/^-+|-+$/g");
    });

    it("refuses to overwrite an existing project", async () => {
        const target = await tempDir();
        await scaffoldProject(target);
        await expect(scaffoldProject(target)).rejects.toThrow(/already exists/);
    });

    it("fails before writing anything when any target file already exists", async () => {
        const target = await tempDir();
        await writeFile(path.join(target, "README.md"), "my readme", "utf8");
        await expect(scaffoldProject(target)).rejects.toThrow(/Refusing to overwrite existing files/);
        expect(existsSync(path.join(target, "evalforge.config.yaml"))).toBe(false);
        expect(existsSync(path.join(target, "tasks"))).toBe(false);
        expect(await readFile(path.join(target, "README.md"), "utf8")).toBe("my readme");
    });
});
