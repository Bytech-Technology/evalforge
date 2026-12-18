"use strict";

/*
 * Benchmark check for the `toolsbox-tool-routes` task.
 * Mounts the real Express router with the project's EJS views and requests
 * tool pages over HTTP.
 */

const assert = require("node:assert/strict");
const path = require("node:path");
const express = require("express");

const ROOT = path.resolve(__dirname, "..");
const router = require(path.join(ROOT, "routes", "routes.js"));

let failed = 0;
let passed = 0;

async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ok   ${name}`);
    } catch (error) {
        failed++;
        console.error(`  FAIL ${name}\n       ${error.message.split("\n")[0]}`);
    }
}

async function withServer(fn) {
    const app = express();
    app.set("view engine", "ejs");
    app.set("views", path.join(ROOT, "views"));
    app.use("/", router);
    const server = await new Promise((resolve) => {
        const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
        const { port } = server.address();
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

(async () => {
    await test("calculator page renders its specific view", async () => {
        await withServer(async (base) => {
            const response = await fetch(`${base}/tools/calculator`);
            const html = await response.text();
            assert.equal(response.status, 200, "calculator page should return 200");
            assert.match(
                html,
                /Aquí estará el contenido de la herramienta\./,
                "calculator should render views/tools/calculator.ejs, not the generic tool view"
            );
            assert.doesNotMatch(
                html,
                /Esta herramienta todavía está en desarrollo\./,
                "calculator should not fall back to the generic placeholder"
            );
        });
    });

    await test("tools without a specific view still render the generic page", async () => {
        await withServer(async (base) => {
            const response = await fetch(`${base}/tools/percentage`);
            const html = await response.text();
            assert.equal(response.status, 200, "percentage page should return 200");
            assert.match(html, /Esta herramienta todavía está en desarrollo\./, "generic placeholder missing");
        });
    });

    await test("unknown tools still return 404", async () => {
        await withServer(async (base) => {
            const response = await fetch(`${base}/tools/does-not-exist`);
            assert.equal(response.status, 404, "unknown tool should return 404");
        });
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
})();
