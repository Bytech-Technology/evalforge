import { existsSync } from "node:fs";
import { readFile, symlink } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { executeTool, resolveInside } from "../src/adapters/fs-tools.js";
import { tempDir, writeFiles } from "./helpers.js";

describe("resolveInside", () => {
    it("resolves nested relative paths inside the root", async () => {
        const root = await tempDir();
        expect(resolveInside(root, "src/index.ts")).toBe(path.join(root, "src", "index.ts"));
        expect(resolveInside(root, ".")).toBe(path.resolve(root));
    });

    it("rejects absolute paths, traversal and empty or NUL paths", async () => {
        const root = await tempDir();
        expect(() => resolveInside(root, "../outside.txt")).toThrow(/escapes/i);
        expect(() => resolveInside(root, "src/../../outside.txt")).toThrow(/escapes/i);
        expect(() => resolveInside(root, "/etc/passwd")).toThrow(/Absolute/i);
        if (process.platform === "win32") {
            expect(() => resolveInside(root, "C:\\Windows\\win.ini")).toThrow(/Absolute/i);
        }
        expect(() => resolveInside(root, "")).toThrow(/Invalid path/i);
        expect(() => resolveInside(root, "bad\0name")).toThrow(/Invalid path/i);
    });
});

describe("executeTool", () => {
    it("writes, reads, lists and deletes files inside the workspace", async () => {
        const root = await tempDir();
        await writeFiles(root, { "src/a.txt": "alpha\nbeta\ngamma\n" });

        const write = await executeTool(root, "write_file", {
            path: "src/nested/new.txt",
            content: "hello",
        });
        expect(write.isError).toBeUndefined();
        expect(await readFile(path.join(root, "src", "nested", "new.txt"), "utf8")).toBe("hello");

        const read = await executeTool(root, "read_file", { path: "src/a.txt" });
        expect(read.content).toBe("alpha\nbeta\ngamma\n");

        const slice = await executeTool(root, "read_file", {
            path: "src/a.txt",
            startLine: 2,
            endLine: 3,
        });
        expect(slice.content).toBe("2: beta\n3: gamma");

        const list = await executeTool(root, "list_files", { path: "src" });
        expect(list.content.split("\n")).toEqual([
            "src/a.txt",
            "src/nested/new.txt",
        ]);

        const del = await executeTool(root, "delete_file", { path: "src/nested/new.txt" });
        expect(del.isError).toBeUndefined();
        expect(existsSync(path.join(root, "src", "nested", "new.txt"))).toBe(false);
    });

    it("blocks path traversal and absolute paths on write and delete", async () => {
        const root = await tempDir();
        const outside = await tempDir();
        const escape = path.join(outside, "pwned.txt");

        const write = await executeTool(root, "write_file", { path: escape, content: "x" });
        expect(write.isError).toBe(true);
        expect(existsSync(escape)).toBe(false);

        const relative = await executeTool(root, "write_file", {
            path: "../escape.txt",
            content: "x",
        });
        expect(relative.isError).toBe(true);

        const del = await executeTool(root, "delete_file", { path: "../escape.txt" });
        expect(del.isError).toBe(true);
    });

    it("protects .git and node_modules from writes and deletes", async () => {
        const root = await tempDir();
        await writeFiles(root, {
            "node_modules/pkg/index.js": "module.exports = 1;",
            ".git/config": "[core]",
        });

        for (const target of ["node_modules/pkg/index.js", ".git/config", ".evalforge/state.json"]) {
            const write = await executeTool(root, "write_file", { path: target, content: "hacked" });
            expect(write.isError).toBe(true);
            expect(write.content).toMatch(/not allowed/i);
            const del = await executeTool(root, "delete_file", { path: target });
            expect(del.isError).toBe(true);
        }
        expect(await readFile(path.join(root, "node_modules/pkg/index.js"), "utf8")).toBe(
            "module.exports = 1;",
        );
        expect(await readFile(path.join(root, ".git/config"), "utf8")).toBe("[core]");
        expect(existsSync(path.join(root, ".evalforge/state.json"))).toBe(false);
    });

    it("does not follow a directory symlink to write outside the workspace", async (ctx) => {
        const root = await tempDir();
        const outside = await tempDir();
        try {
            await symlink(outside, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
        } catch {
            ctx.skip();
            return;
        }

        const write = await executeTool(root, "write_file", {
            path: "linked/escaped.txt",
            content: "nope",
        });
        expect(write.isError).toBe(true);
        expect(write.content).toMatch(/outside the sandbox/i);
        expect(existsSync(path.join(outside, "escaped.txt"))).toBe(false);
    });

    it("does not create directories outside the sandbox through a directory symlink", async (ctx) => {
        const root = await tempDir();
        const outside = await tempDir();
        try {
            await symlink(outside, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
        } catch {
            ctx.skip();
            return;
        }

        const write = await executeTool(root, "write_file", {
            path: "linked/new-dir/escaped.txt",
            content: "nope",
        });
        expect(write.isError).toBe(true);
        expect(existsSync(path.join(outside, "new-dir"))).toBe(false);

        const list = await executeTool(root, "list_files", { path: "linked" });
        expect(list.isError).toBe(true);
        expect(list.content).toMatch(/escapes the sandbox/i);
    });

    it("does not read or write through a file symlink that points outside", async (ctx) => {
        const root = await tempDir();
        const outside = await tempDir();
        const secret = path.join(outside, "secret.txt");
        await writeFiles(outside, { "secret.txt": "top-secret" });
        try {
            await symlink(secret, path.join(root, "link.txt"), "file");
        } catch {
            ctx.skip();
            return;
        }

        const read = await executeTool(root, "read_file", { path: "link.txt" });
        expect(read.isError).toBe(true);
        expect(read.content).toMatch(/Reading outside the sandbox/i);
        expect(read.content).not.toContain("top-secret");

        const write = await executeTool(root, "write_file", { path: "link.txt", content: "hacked" });
        expect(write.isError).toBe(true);
        expect(write.content).toMatch(/symbolic link/i);
        expect(await readFile(secret, "utf8")).toBe("top-secret");

        // Removing the link itself is safe and does not touch the target.
        const del = await executeTool(root, "delete_file", { path: "link.txt" });
        expect(del.isError).toBeUndefined();
        expect(await readFile(secret, "utf8")).toBe("top-secret");
    });

    it("rejects writing through a dangling file symlink without creating the outside target", async (ctx) => {
        const root = await tempDir();
        const outside = await tempDir();
        const external = path.join(outside, "new-file.txt");
        try {
            await symlink(external, path.join(root, "output.txt"), "file");
        } catch {
            ctx.skip();
            return;
        }

        const write = await executeTool(root, "write_file", { path: "output.txt", content: "escaped" });
        expect(write.isError).toBe(true);
        expect(write.content).toMatch(/symbolic link/i);
        expect(existsSync(external)).toBe(false);
    });

    it("rejects a file symlink as a write target even when it points inside the workspace", async (ctx) => {
        const root = await tempDir();
        await writeFiles(root, { "real.txt": "original" });
        try {
            await symlink(path.join(root, "real.txt"), path.join(root, "link.txt"), "file");
        } catch {
            ctx.skip();
            return;
        }

        const read = await executeTool(root, "read_file", { path: "link.txt" });
        expect(read.isError).toBeUndefined();
        expect(read.content).toBe("original");

        const write = await executeTool(root, "write_file", { path: "link.txt", content: "changed" });
        expect(write.isError).toBe(true);
        expect(write.content).toMatch(/symbolic link/i);
        expect(await readFile(path.join(root, "real.txt"), "utf8")).toBe("original");
    });

    it("rejects writing through a dangling symlink whose target is inside the workspace", async (ctx) => {
        const root = await tempDir();
        const internal = path.join(root, "missing.txt");
        try {
            await symlink(internal, path.join(root, "link.txt"), "file");
        } catch {
            ctx.skip();
            return;
        }

        const write = await executeTool(root, "write_file", { path: "link.txt", content: "nope" });
        expect(write.isError).toBe(true);
        expect(write.content).toMatch(/symbolic link/i);
        expect(existsSync(internal)).toBe(false);
    });

    it("rejects writing through a dangling directory symlink without creating anything outside", async (ctx) => {
        const root = await tempDir();
        const outside = await tempDir();
        const missingDir = path.join(outside, "missing-dir");
        try {
            await symlink(
                missingDir,
                path.join(root, "linked"),
                process.platform === "win32" ? "junction" : "dir",
            );
        } catch {
            ctx.skip();
            return;
        }

        const write = await executeTool(root, "write_file", {
            path: "linked/new-dir/escaped.txt",
            content: "nope",
        });
        expect(write.isError).toBe(true);
        expect(write.content).toMatch(/symbolic link|outside the sandbox/i);
        expect(existsSync(missingDir)).toBe(false);
        expect(existsSync(path.join(outside, "new-dir"))).toBe(false);
    });

    it("deletes a directory symlink without touching the outside target", async (ctx) => {
        const root = await tempDir();
        const outside = await tempDir();
        await writeFiles(outside, { "keep.txt": "keep" });
        try {
            await symlink(
                outside,
                path.join(root, "linked"),
                process.platform === "win32" ? "junction" : "dir",
            );
        } catch {
            ctx.skip();
            return;
        }

        const del = await executeTool(root, "delete_file", { path: "linked" });
        expect(del.isError).toBeUndefined();
        expect(existsSync(path.join(root, "linked"))).toBe(false);
        expect(await readFile(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
    });

    it("returns tool errors instead of throwing for unknown tools and bad arguments", async () => {
        const root = await tempDir();
        const unknown = await executeTool(root, "run_shell", {});
        expect(unknown.isError).toBe(true);
        expect(unknown.content).toMatch(/Unknown tool/);

        const badArgs = await executeTool(root, "write_file", { path: "a.txt", content: 42 });
        expect(badArgs.isError).toBe(true);
        expect(badArgs.content).toMatch(/must be a string/);

        const missing = await executeTool(root, "read_file", { path: "does-not-exist.txt" });
        expect(missing.isError).toBe(true);
    });
});
