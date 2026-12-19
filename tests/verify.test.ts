import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "../src/config/load.js";
import { verifyTasks } from "../src/core/verify.js";
import { scaffoldProject } from "../src/scaffold.js";
import { tempDir, writeFiles } from "./helpers.js";

describe("verifyTasks", () => {
    it("applies the golden patch and runs checks in a sandbox without touching the repo", async () => {
        const root = await tempDir();
        await scaffoldProject(root);
        const textBefore = await readFile(path.join(root, "app", "src", "text.js"), "utf8");
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));

        const results = await verifyTasks(project);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ taskId: "fix-slugify", ok: true });
        expect(results[0].durationMs).toBeGreaterThanOrEqual(0);
        expect(results[0].error).toBeUndefined();

        expect(await readFile(path.join(root, "app", "src", "text.js"), "utf8")).toBe(textBefore);
    }, 60_000);

    it("reports missing patches, patches that do not apply and failing checks", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": `version: 1
agents:
  oracle:
    adapter: oracle
`,
            "tasks/no-patch.yaml": `id: no-patch
name: No patch
repo: app
prompt: Do something.
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "tasks/bad-patch.yaml": `id: bad-patch
name: Bad patch
repo: app
prompt: Do something.
goldenPatch: bad.patch
checks:
  - name: ok
    command: node -e "process.exit(0)"
`,
            "tasks/failing-check.yaml": `id: failing-check
name: Failing check
repo: app
prompt: Do something.
goldenPatch: fail.patch
checks:
  - name: unit
    command: node -e "console.error('boom'); process.exit(3)"
`,
            "tasks/bad.patch": `diff --git a/src/value.js b/src/value.js
--- a/src/value.js
+++ b/src/value.js
@@ -1 +1 @@
-export const value = 999;
+export const value = 2;
`,
            "tasks/fail.patch": `diff --git a/src/value.js b/src/value.js
--- a/src/value.js
+++ b/src/value.js
@@ -1 +1 @@
-export const value = 1;
+export const value = 2;
`,
            "app/src/value.js": "export const value = 1;\n",
        });
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const results = await verifyTasks(project);
        const byId = new Map(results.map((result) => [result.taskId, result]));

        expect(byId.get("no-patch")).toMatchObject({ ok: false });
        expect(byId.get("no-patch")?.error).toContain("no goldenPatch");

        expect(byId.get("bad-patch")).toMatchObject({ ok: false });
        expect(byId.get("bad-patch")?.error).toContain("goldenPatch did not apply");

        expect(byId.get("failing-check")).toMatchObject({
            ok: false,
            failedChecks: ["unit"],
        });
        expect(byId.get("failing-check")?.error).toContain('check "unit" failed (exit 3)');
        expect(byId.get("failing-check")?.error).toContain("boom");

        // El repo original sigue intacto después de verificar todas las tareas.
        expect(await readFile(path.join(root, "app", "src", "value.js"), "utf8")).toBe(
            "export const value = 1;\n",
        );
    }, 60_000);

    it("runs setup commands before applying the golden patch", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "evalforge.config.yaml": "version: 1\nagents:\n  oracle:\n    adapter: oracle\n",
            "tasks/setup.yaml": `id: with-setup
name: With setup
repo: app
prompt: Do something.
setup:
  - node setup.mjs
goldenPatch: fix.patch
checks:
  - name: setup-ran
    command: node check.mjs
`,
            "tasks/fix.patch": `diff --git a/src/value.js b/src/value.js
--- a/src/value.js
+++ b/src/value.js
@@ -1 +1 @@
-export const value = 1;
+export const value = 2;
`,
            "app/setup.mjs": `import { writeFileSync } from "node:fs";
writeFileSync("setup-marker.txt", "ok");
`,
            "app/check.mjs": `import { existsSync } from "node:fs";
process.exit(existsSync("setup-marker.txt") ? 0 : 1);
`,
            "app/src/value.js": "export const value = 1;\n",
        });
        const project = await loadProject(path.join(root, "evalforge.config.yaml"));
        const results = await verifyTasks(project);
        expect(results).toEqual([
            expect.objectContaining({ taskId: "with-setup", ok: true }),
        ]);
    }, 60_000);
});
