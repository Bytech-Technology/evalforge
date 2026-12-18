"use strict";

/*
 * Benchmark check for the `ml-build-guards` task.
 * Runs scripts/build.js in throwaway copies of the project and asserts
 * the build's validation and output guarantees.
 */

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
let failed = 0;
let passed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ok   ${name}`);
    } catch (error) {
        failed++;
        console.error(`  FAIL ${name}\n       ${error.message.split("\n")[0]}`);
    }
}

function copyProject(mutate) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-website-check-"));
    for (const file of ["index.html", "robots.txt", "sitemap.xml", "config.json"]) {
        fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
    }
    for (const folder of ["css", "js", "assets", "scripts"]) {
        fs.cpSync(path.join(ROOT, folder), path.join(dir, folder), { recursive: true });
    }
    if (mutate) mutate(dir);
    return dir;
}

function readConfig(dir) {
    return JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
}

function writeConfig(dir, config) {
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(config, null, 2));
}

function runBuild(dir) {
    const result = spawnSync(process.execPath, ["scripts/build.js"], { cwd: dir, encoding: "utf8" });
    return {
        status: result.status,
        output: `${result.stdout || ""}\n${result.stderr || ""}`,
    };
}

function build(mutate) {
    const dir = copyProject(mutate);
    try {
        const result = runBuild(dir);
        return { dir, ...result };
    } catch (error) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw error;
    }
}

test("valid config builds dist/ with tokens replaced", () => {
    const { dir, status, output } = build();
    try {
        assert.equal(status, 0, `build exited with ${status}: ${output.trim()}`);
        const html = fs.readFileSync(path.join(dir, "dist", "index.html"), "utf8");
        const robots = fs.readFileSync(path.join(dir, "dist", "robots.txt"), "utf8");
        assert.ok(html.includes("https://ml-obras.vercel.app/"), "siteUrl not replaced");
        assert.ok(!/__[A-Z][A-Z0-9_]*__/.test(html), "unresolved token left in index.html");
        assert.ok(!html.includes("@ml:facebook"), "empty social block was not stripped");
        assert.ok(!html.includes("__FB_URL__"), "empty social URL token survived");
        assert.ok(html.includes('data-count="400"'), "stats.projects not replaced");
        assert.ok(robots.includes("Sitemap: https://ml-obras.vercel.app/sitemap.xml"), "robots.txt not rendered");
        assert.ok(fs.existsSync(path.join(dir, "dist", "css", "styles.css")), "css not copied");
        assert.ok(fs.existsSync(path.join(dir, "dist", "js", "main.js")), "js not copied");
        assert.ok(fs.existsSync(path.join(dir, "dist", "assets", "img", "logo.svg")), "assets not copied");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("non-empty social URL is rendered and its block is kept", () => {
    const { dir, status, output } = build((d) => {
        const config = readConfig(d);
        config.social.facebook = "https://facebook.com/mlobras";
        config.social.instagram = "https://instagram.com/mlobras";
        writeConfig(d, config);
    });
    try {
        assert.equal(status, 0, `build exited with ${status}: ${output.trim()}`);
        const html = fs.readFileSync(path.join(dir, "dist", "index.html"), "utf8");
        assert.ok(html.includes("https://facebook.com/mlobras"), "facebook URL missing");
        assert.ok(html.includes("https://instagram.com/mlobras"), "instagram URL missing");
        assert.ok(!/__[A-Z][A-Z0-9_]*__/.test(html), "unresolved token left in index.html");
        assert.ok(html.includes("social-chip"), "social chips were stripped even though URLs exist");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("missing siteUrl fails before creating dist/", () => {
    const { dir, status, output } = build((d) => {
        const config = readConfig(d);
        delete config.siteUrl;
        writeConfig(d, config);
    });
    try {
        assert.notEqual(status, 0, "build should fail without siteUrl");
        assert.match(output.toLowerCase(), /siteurl/, "error should mention siteUrl");
        assert.ok(!fs.existsSync(path.join(dir, "dist")), "dist/ should not be created on config errors");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("relative siteUrl is rejected", () => {
    const { dir, status, output } = build((d) => {
        const config = readConfig(d);
        config.siteUrl = "ml-obras.vercel.app";
        writeConfig(d, config);
    });
    try {
        assert.notEqual(status, 0, "build should fail for a non-http(s) siteUrl");
        assert.match(output.toLowerCase(), /siteurl/, "error should mention siteUrl");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("negative stats.projects is rejected", () => {
    const { dir, status, output } = build((d) => {
        const config = readConfig(d);
        config.stats.projects = -1;
        writeConfig(d, config);
    });
    try {
        assert.notEqual(status, 0, "build should fail for negative stats.projects");
        assert.match(output.toLowerCase(), /stats\.projects/, "error should mention stats.projects");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("non-integer stats.projects is rejected", () => {
    const { dir, status, output } = build((d) => {
        const config = readConfig(d);
        config.stats.projects = "400";
        writeConfig(d, config);
    });
    try {
        assert.notEqual(status, 0, "build should fail when stats.projects is not a number");
        assert.match(output.toLowerCase(), /stats\.projects/, "error should mention stats.projects");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("social URLs without scheme are rejected", () => {
    const { dir, status, output } = build((d) => {
        const config = readConfig(d);
        config.social.facebook = "facebook.com/mlobras";
        writeConfig(d, config);
    });
    try {
        assert.notEqual(status, 0, "build should fail for an invalid facebook URL");
        assert.match(output.toLowerCase(), /facebook/, "error should mention facebook");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("javascript: URLs in social links are rejected", () => {
    const { dir, status, output } = build((d) => {
        const config = readConfig(d);
        config.social.instagram = "javascript:alert(1)";
        writeConfig(d, config);
    });
    try {
        assert.notEqual(status, 0, "build should fail for a non-http(s) instagram URL");
        assert.match(output.toLowerCase(), /instagram/, "error should mention instagram");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("unknown template tokens fail the build and name the file and token", () => {
    const { dir, status, output } = build((d) => {
        const file = path.join(d, "index.html");
        const html = fs.readFileSync(file, "utf8");
        fs.writeFileSync(file, html.replace("</head>", '<meta name="x" content="__UNKNOWN_TOKEN__"></head>'));
    });
    try {
        assert.notEqual(status, 0, "build should fail when a template token is unresolved");
        assert.match(output, /__UNKNOWN_TOKEN__/, "error should include the token");
        assert.match(output.toLowerCase(), /index\.html/, "error should include the file");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
