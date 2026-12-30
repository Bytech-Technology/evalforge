import { describe, expect, it } from "vitest";
import type { CheckResult } from "../src/core/checks.js";
import {
    buildConsoleLeaderboard,
    formatRunSummary,
    formatTrialLines,
    renderTable,
    trialFailureReason,
} from "../src/report/console.js";
import { renderReport } from "../src/report/html.js";
import type { TrialResult } from "../src/core/types.js";
import { makeOutcome, makeRun, makeTrial } from "./factories.js";

const ANSI = /\u001b\[[0-9;]*m/g;

function stripAnsi(text: string): string {
    return text.replace(ANSI, "");
}

function check(overrides: Partial<CheckResult> = {}): CheckResult {
    return {
        name: "tests",
        command: "npm test",
        passed: true,
        exitCode: 0,
        durationMs: 500,
        timedOut: false,
        output: "all good",
        ...overrides,
    };
}

const EVIL_AGENT = '<img src=x onerror=alert(1)>';
const EVIL_NAME = "Fix slugify & <escape>";

function reportRun() {
    const results = [
        makeTrial({
            agent: "oracle",
            taskId: "slugify",
            taskName: EVIL_NAME,
            trial: 1,
            passed: true,
            durationMs: 1200,
            checks: [check()],
            diff: {
                filesChanged: 1,
                insertions: 12,
                deletions: 3,
                files: [{ path: "src/text.js", insertions: 12, deletions: 3, binary: false }],
            },
            agentOutcome: makeOutcome({
                tokens: { inputTokens: 1200, outputTokens: 300 },
                costUsd: 0.0042,
                transcript: "step 1\n</pre><script>alert('t')</script>",
            }),
        }),
        makeTrial({
            agent: "oracle",
            taskId: "cleanup",
            taskName: "Cleanup",
            trial: 1,
            passed: true,
            durationMs: 800,
            checks: [check()],
            agentOutcome: makeOutcome({
                tokens: { inputTokens: 800, outputTokens: 200 },
                costUsd: 0.0018,
            }),
        }),
        makeTrial({
            agent: EVIL_AGENT,
            taskId: "slugify",
            taskName: EVIL_NAME,
            trial: 1,
            passed: false,
            durationMs: 3000,
            checks: [
                check({
                    passed: false,
                    exitCode: 1,
                    output: '<script>alert("x")</script>',
                }),
            ],
            error: 'Agent crashed: <script>alert("err")</script>',
            agentOutcome: makeOutcome({ transcript: "bad <b>html</b>" }),
        }),
    ];
    return makeRun(results, { id: "20260101-000000-evil", evalforgeVersion: "9.9.9-test" });
}

describe("renderReport", () => {
    it("renders summary metrics, leaderboard, matrix and trial evidence", () => {
        const run = reportRun();
        const html = renderReport(run);

        expect(html.startsWith("<!doctype html>")).toBe(true);
        expect(html).toContain("EvalForge report");
        expect(html).toContain("20260101-000000-evil");
        expect(html).toContain("9.9.9-test");
        expect(html).toContain("2 of 3 trials passed");
        expect(html).toContain("66.7%");
        expect(html).toContain("$0.0060");
        expect(html).toContain("2.5k");
        expect(html).toContain("2.0k in / 500 out");
        expect(html).toContain("src/text.js");
        expect(html).toContain(">+12<");
        expect(html).toContain(">−3<");
        expect(html).not.toContain("http://");
        expect(html).not.toContain("https://");
    });

    it("distinguishes a reported zero cost from unknown cost and shows coverage", () => {
        const zero = makeRun([
            makeTrial({
                agent: "free",
                taskId: "task-a",
                passed: true,
                agentOutcome: makeOutcome({ costUsd: 0, costSource: "reported" }),
            }),
            makeTrial({
                agent: "free",
                taskId: "task-b",
                passed: false,
                agentOutcome: makeOutcome({ costUsd: 0, costSource: "estimated" }),
            }),
        ]);
        const zeroHtml = renderReport(zero);
        expect(zeroHtml).toContain("2/2 trials with cost");
        expect(zeroHtml).toContain("$0.00 <span class=\"muted\">(2/2)</span>");

        const unknown = makeRun([
            makeTrial({
                agent: "cli",
                taskId: "task-a",
                passed: true,
                agentOutcome: makeOutcome(),
            }),
            makeTrial({
                agent: "cli",
                taskId: "task-b",
                passed: false,
                agentOutcome: makeOutcome(),
            }),
        ]);
        const unknownHtml = renderReport(unknown);
        expect(unknownHtml).toContain("0/2 trials with cost");
        expect(unknownHtml).toContain("— <span class=\"muted\">(0/2)</span>");
        expect(unknownHtml).not.toContain("$0.00 <span");

        const partial = makeRun([
            makeTrial({
                agent: "mixed",
                taskId: "task-a",
                passed: true,
                agentOutcome: makeOutcome({ costUsd: 0.0125, costSource: "estimated" }),
            }),
            makeTrial({
                agent: "mixed",
                taskId: "task-b",
                passed: true,
                agentOutcome: makeOutcome(),
            }),
        ]);
        const partialHtml = renderReport(partial);
        expect(partialHtml).toContain("1/2 trials with cost");
        expect(partialHtml).toContain("$0.01 <span class=\"muted\">(1/2)</span>");
        expect(partialHtml).toContain("$0.01 est.");
    });

    it("ranks agents by pass rate and shows per-task badges", () => {
        const html = renderReport(reportRun());
        const table = html.slice(
            html.indexOf('<table class="leaderboard">'),
            html.indexOf("</table>", html.indexOf('<table class="leaderboard">')),
        );
        expect(table.indexOf('agent-name">oracle')).toBeGreaterThan(-1);
        expect(table.indexOf('agent-name">oracle')).toBeLessThan(
            table.indexOf('agent-name">&lt;img src=x onerror=alert(1)&gt;'),
        );
        expect(table).toContain('<span class="rank">1</span><span class="agent-name">oracle</span>');
        expect(table).toContain('<span class="rank">2</span>');
        // Cada celda de tarea muestra trials pasados / trials totales de ese agente en esa tarea.
        expect(table).toContain('<span class="badge ok">1/1</span>');
        expect(table).toContain('<span class="badge bad">0/1</span>');
        expect(table).toContain('<span class="badge bad">0/0</span>');
        expect(html).toContain('<span class="pill ok">PASS</span>');
        expect(html).toContain('<span class="pill bad">FAIL</span>');
        expect(html).toContain('class="trial ok"');
        expect(html).toContain('class="trial bad"');
    });

    it("escapes every dynamic value, including transcripts, errors and check outputs", () => {
        const run = reportRun();
        const html = renderReport(run);

        expect(html).not.toContain("<script>alert");
        expect(html).not.toContain("<img src=x");
        expect(html).not.toContain("</pre><script>");
        expect(html).not.toContain("<b>html</b>");
        expect(html).toContain("Fix slugify &amp; &lt;escape&gt;");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
        expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
        expect(html).toContain('Agent crashed: &lt;script&gt;alert(&quot;err&quot;)&lt;/script&gt;');
        expect(html).toContain("bad &lt;b&gt;html&lt;/b&gt;");
        expect(html).toContain("&lt;/pre&gt;&lt;script&gt;alert(&#39;t&#39;)&lt;/script&gt;");

        // Solo deben existir el data island y el script de mejoras del reporte.
        expect(html.match(/<script/gi)).toHaveLength(2);
        expect(html.match(/<\/script>/gi)).toHaveLength(2);
        // El script inline no contiene HTML de usuario ni cierra su propia etiqueta.
        const inline = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
        expect(inline).not.toContain("</script");
        expect(inline).not.toContain("alert(");
    });

    it("renders the filter toolbar, theme toggle, timing overview and search data attributes", () => {
        const timings = {
            sandboxMs: 300,
            setupMs: 50,
            agentMs: 1000,
            protectMs: 100,
            checksMs: 900,
            diffMs: 150,
        };
        const run = makeRun([
            makeTrial({
                agent: "oracle",
                taskId: "slugify",
                taskName: "Fix slugify",
                passed: true,
                timings,
                diff: {
                    filesChanged: 1,
                    insertions: 2,
                    deletions: 1,
                    files: [{ path: "src/unique-file.js", insertions: 2, deletions: 1, binary: false }],
                },
                agentOutcome: makeOutcome({ transcript: "found needle-token in transcript" }),
            }),
            makeTrial({
                agent: "noop",
                taskId: "cleanup",
                taskName: "Cleanup",
                passed: false,
                timings,
            }),
        ]);
        const html = renderReport(run);

        // Toolbar and theme toggle.
        expect(html).toContain('id="theme-toggle"');
        expect(html).toContain('id="trial-search"');
        expect(html).toContain('id="status-filter"');
        expect(html).toContain('id="agent-filter"');
        expect(html).toContain('id="task-filter"');
        expect(html).toContain('id="expand-all"');
        expect(html).toContain('id="collapse-all"');
        expect(html).toContain('id="trial-empty"');
        expect(html).toContain('data-theme="light"');

        // Searchable, filterable trial data attributes (escaped for HTML attribute context).
        expect(html).toContain('data-trial data-agent="oracle" data-task="slugify" data-status="passed"');
        expect(html).toContain('data-trial data-agent="noop" data-task="cleanup" data-status="failed"');
        expect(html).toContain("found needle-token in transcript");
        expect(html).toContain("src/unique-file.js");

        // Aggregate timing panel.
        expect(html).toContain('id="timing-title"');
        expect(html).toContain("Where the time went");
        expect(html).toContain("2 timed trials");
        expect(html).toContain("timing-seg phase-agent");

        // Legacy runs without timings keep rendering without the overview panel.
        const legacy = renderReport(reportRun());
        expect(legacy).not.toContain('id="timing-title"');
        expect(legacy).not.toContain("Where the time went");
        // Filters still exist for legacy runs.
        expect(legacy).toContain('id="trial-search"');
    });

    it("embeds the full run as a parseable JSON data island", () => {
        const run = reportRun();
        const html = renderReport(run);
        const marker = '<script type="application/json" id="evalforge-run">';
        const start = html.indexOf(marker);
        expect(start).toBeGreaterThan(-1);
        const jsonStart = start + marker.length;
        const end = html.indexOf("</script>", jsonStart);
        const island = html.slice(jsonStart, end);
        expect(island).not.toContain("<");
        expect(JSON.parse(island)).toEqual(run);
    });

    it("handles an empty run without throwing", () => {
        const html = renderReport(makeRun([]));
        expect(html).toContain("No agents were evaluated in this run.");
        expect(html).toContain("Nothing to show.");
    });

    it("adds a pass@k panel only when agents run more than one trial per task", () => {
        const single = renderReport(reportRun());
        expect(single).not.toContain('id="passk-title"');

        const multi = makeRun(
            [
                makeTrial({ agent: "oracle", taskId: "slugify", trial: 1, passed: true }),
                makeTrial({ agent: "oracle", taskId: "slugify", trial: 2, passed: true }),
                makeTrial({ agent: "oracle", taskId: "slugify", trial: 3, passed: false }),
                makeTrial({ agent: "noop", taskId: "slugify", trial: 1, passed: false }),
                makeTrial({ agent: "noop", taskId: "slugify", trial: 2, passed: false }),
                makeTrial({ agent: "noop", taskId: "slugify", trial: 3, passed: false }),
            ],
            { trialsPerTask: 3 },
        );
        const html = renderReport(multi);
        const start = html.indexOf('id="passk-title"');
        expect(start).toBeGreaterThan(-1);
        const section = html.slice(start, html.indexOf("</section>", start));
        expect(section).toContain("pass@1");
        expect(section).toContain("pass@2");
        expect(section).toContain("pass@3");
        expect(section).toContain("66.7%");
        expect(section).toContain("100.0%");
        expect(section).toContain("0.0%");
        // Ordenado por pass rate: oracle primero.
        expect(section.indexOf("oracle")).toBeLessThan(section.indexOf("noop"));
    });

    it("shows per-trial phase timings and separates agent time from total time", () => {
        const timings = {
            sandboxMs: 300,
            setupMs: 0,
            agentMs: 1000,
            protectMs: 100,
            checksMs: 900,
            diffMs: 200,
        };
        const timed = makeRun(
            [
                makeTrial({
                    agent: "oracle",
                    taskId: "slugify",
                    durationMs: 2500,
                    timings,
                }),
            ],
            { durationMs: 2500 },
        );
        const html = renderReport(timed);
        expect(html).toContain("Agent time");
        expect(html).toContain("Total time");
        expect(html).toContain('<td class="num">1.0s</td>');
        expect(html).toContain('<td class="num">2.5s</td>');
        expect(html).toContain("2.5s (agent 1.0s)");
        expect(html).toContain("timing-chip phase-sandbox");
        expect(html).toContain("timing-chip phase-agent");
        expect(html).toContain("timing-chip phase-checks");
        expect(html).toContain("timing-seg phase-diff");
        expect(html).not.toContain("timing-chip phase-setup");
        expect(html).not.toContain("No timing data recorded.");

        const legacy = renderReport(reportRun());
        expect(legacy).not.toContain("No timing data recorded.");
        expect(legacy).not.toContain('<div class="timings">');
        expect(legacy).toContain('<td class="num">—</td>');
    });

    it("renders per-file unified diffs and truncation notes", () => {
        const patch = [
            "diff --git a/src/a.js b/src/a.js",
            "index 1111111..2222222 100644",
            "--- a/src/a.js",
            "+++ b/src/a.js",
            "@@ -1,2 +1,2 @@",
            " keep",
            "-<script>bad()</script>",
            "+good()",
            "... [diff truncated: 3 more lines, 42 more bytes]",
        ].join("\n");
        const run = makeRun([
            makeTrial({
                agent: "oracle",
                taskId: "slugify",
                diff: {
                    filesChanged: 1,
                    insertions: 1,
                    deletions: 1,
                    files: [
                        {
                            path: "src/a.js",
                            insertions: 1,
                            deletions: 1,
                            binary: false,
                            patch,
                            patchTruncated: true,
                        },
                    ],
                },
            }),
        ]);
        const html = renderReport(run);
        expect(html).toContain('<details class="diff-file">');
        expect(html).toContain('<pre class="diff-patch">');
        expect(html).toContain('<span class="diff-meta">diff --git a/src/a.js b/src/a.js</span>');
        expect(html).toContain('<span class="diff-hunk">@@ -1,2 +1,2 @@</span>');
        expect(html).toContain('<span class="diff-add">+good()</span>');
        expect(html).toContain('<span class="diff-del">-&lt;script&gt;bad()&lt;/script&gt;</span>');
        expect(html).toContain('<span class="diff-note">... [diff truncated: 3 more lines, 42 more bytes]</span>');
        expect(html).toContain('<span class="diff-truncated">truncated</span>');
        expect(html).not.toContain("<script>bad()</script>");
    });

    it("renders the run manifest with task definitions and redacted config hash", () => {
        const manifestRun = makeRun(
            [
                makeTrial({
                    agent: "oracle",
                    taskId: "fix",
                    passed: true,
                }),
            ],
            {
                schemaVersion: 2,
                manifest: {
                    configHash: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
                    config: {
                        version: 1,
                        tasksDir: "tasks",
                        runsDir: ".runs",
                        agents: { oracle: { adapter: "oracle" } },
                    },
                    tasks: [
                        {
                            id: "fix",
                            name: "Fix <value>",
                            description: "Change the value.",
                            source: "tasks/fix.yaml",
                            repo: "app",
                            repoRevision: "0123456789abcdef",
                            goldenPatch: "fix.patch",
                            prompt: "Change value to <2>.",
                            setup: ["npm ci"],
                            checks: [{ name: "tests", command: "npm test", timeoutSec: 30 }],
                            protect: ["test"],
                            tags: ["unit"],
                        },
                    ],
                },
            },
        );
        const html = renderReport(manifestRun);
        expect(html).toContain('id="manifest-title"');
        expect(html).toContain("Run manifest");
        expect(html).toContain("abcdef123456");
        expect(html).toContain("Fix &lt;value&gt;");
        expect(html).toContain("Change value to &lt;2&gt;.");
        expect(html).toContain("tasks/fix.yaml");
        expect(html).toContain("0123456789abcdef");
        expect(html).toContain("fix.patch");
        expect(html).toContain("npm ci");
        expect(html).toContain("npm test");
        expect(html).toContain("30s");
        expect(html).toContain("<code>test</code>");
        expect(html).not.toContain("Fix <value>");
        expect(html).not.toContain("Change value to <2>.");

        // Runs saved before v0.2 have no manifest and must render without the panel.
        expect(renderReport(reportRun())).not.toContain('id="manifest-title"');
    });

    it("renders v3 suite, environment and agent fingerprints with provenances", () => {
        const suiteFp = "1111111111111111111111111111111111111111111111111111111111111111";
        const envFp = "2222222222222222222222222222222222222222222222222222222222222222";
        const agentFp = "3333333333333333333333333333333333333333333333333333333333333333";
        const contentHash = "4444444444444444444444444444444444444444444444444444444444444444";
        const lockHash = "5555555555555555555555555555555555555555555555555555555555555555";
        const patchHash = "6666666666666666666666666666666666666666666666666666666666666666";
        const provenanceRun = makeRun(
            [makeTrial({ agent: "openai", taskId: "fix", passed: true })],
            {
                schemaVersion: 3,
                manifest: {
                    configHash: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
                    suiteFingerprint: suiteFp,
                    environmentFingerprint: envFp,
                    agentFingerprints: { openai: agentFp },
                    repos: [
                        {
                            repo: "app",
                            repoRevision: "0123456789abcdef",
                            dirty: true,
                            contentHash,
                        },
                    ],
                    environment: {
                        platform: "linux",
                        arch: "x64",
                        release: "6.8.0-test",
                        node: "v22.0.0",
                        git: "git version 2.45.0",
                        evalforge: "0.3.0",
                        lockfiles: [{ path: "app/package-lock.json", sha256: lockHash }],
                    },
                    agents: {
                        openai: {
                            adapter: "openai",
                            provider: "openai-compatible",
                            model: "test-model",
                            command: null,
                            cliVersion: null,
                            adapterVersion: "0.3.0",
                            reportedModels: ["<model-reported>"],
                            modelFingerprints: ["fp_<provider>"],
                        },
                    },
                    config: {
                        version: 1,
                        tasksDir: "tasks",
                        runsDir: ".runs",
                        agents: {
                            openai: {
                                adapter: "openai",
                                baseUrl: "https://api.example.com/v1",
                                apiKeyEnv: "OPENAI_API_KEY",
                                model: "test-model",
                                maxSteps: 24,
                            },
                        },
                    },
                    tasks: [
                        {
                            id: "fix",
                            name: "Fix value",
                            description: "",
                            source: "tasks/fix.yaml",
                            repo: "app",
                            repoRevision: "0123456789abcdef",
                            goldenPatch: "fix.patch",
                            goldenPatchHash: patchHash,
                            prompt: "Fix it.",
                            setup: [],
                            checks: [{ name: "tests", command: "npm test" }],
                            protect: [],
                            tags: [],
                        },
                    ],
                },
            },
        );
        const html = renderReport(provenanceRun);
        expect(html).toContain(suiteFp.slice(0, 12));
        expect(html).toContain(envFp.slice(0, 12));
        expect(html).toContain(agentFp.slice(0, 12));
        expect(html).toContain(contentHash.slice(0, 12));
        expect(html).toContain(lockHash.slice(0, 12));
        expect(html).toContain(patchHash.slice(0, 12));
        expect(html).toContain("app/package-lock.json");
        expect(html).toContain("6.8.0-test");
        expect(html).toContain("git version 2.45.0");
        expect(html).toContain("dirty");
        expect(html).toContain("reported model");
        expect(html).toContain("&lt;model-reported&gt;");
        expect(html).toContain("fp_&lt;provider&gt;");
        expect(html).not.toContain("<model-reported>");
    });

    it("tolerates legacy run summaries without passAtK", () => {
        const run = reportRun();
        for (const agent of run.summary.agents) {
            delete (agent as Partial<typeof agent>).passAtK;
        }
        const html = renderReport(run);
        expect(html).toContain("EvalForge report");
        expect(html).not.toContain('id="passk-title"');
    });
});

describe("console report", () => {
    it("renders aligned plain-text tables", () => {
        const table = renderTable(
            ["Agent", "Pass rate", "Passed"],
            [
                ["oracle", "100.0%", "2/2"],
                ["a-very-long-agent-name", "0.0%", "0/2"],
            ],
            ["left", "right", "right"],
        );
        expect(table.split("\n")).toEqual([
            "Agent                   Pass rate  Passed",
            "----------------------  ---------  ------",
            "oracle                     100.0%     2/2",
            "a-very-long-agent-name       0.0%     0/2",
        ]);
    });

    it("picks the most informative failure reason", () => {
        expect(trialFailureReason(makeTrial({ agent: "a", taskId: "t", passed: true }))).toBeNull();
        expect(
            trialFailureReason(
                makeTrial({
                    agent: "a",
                    taskId: "t",
                    passed: false,
                    error: "Agent timed out after 5s.",
                    checks: [check({ passed: false })],
                }),
            ),
        ).toBe("Agent timed out after 5s.");
        expect(
            trialFailureReason(
                makeTrial({
                    agent: "a",
                    taskId: "t",
                    passed: false,
                    checks: [
                        check(),
                        check({ name: "lint", passed: false, timedOut: true, exitCode: null }),
                    ],
                }),
            ),
        ).toBe('check "lint" failed (timed out)');
        expect(
            trialFailureReason(makeTrial({ agent: "a", taskId: "t", passed: false })),
        ).toBe("trial failed");
    });

    it("formats per-trial lines with status, diff and failure reason", () => {
        const lines = stripAnsi(
            formatTrialLines(
                makeTrial({
                    agent: "oracle",
                    taskId: "slugify",
                    trial: 2,
                    passed: true,
                    durationMs: 1500,
                    diff: {
                        filesChanged: 1,
                        insertions: 12,
                        deletions: 3,
                        files: [],
                    },
                    sandboxPath: "/tmp/sandbox-1",
                }),
            ).join("\n"),
        );
        expect(lines).toContain("PASS oracle · slugify t2 · 1.5s · +12 -3");
        expect(lines).toContain("sandbox: /tmp/sandbox-1");

        const failed = stripAnsi(
            formatTrialLines(
                makeTrial({
                    agent: "noop",
                    taskId: "slugify",
                    passed: false,
                    checks: [check({ name: "tests", passed: false, exitCode: 1 })],
                }),
            ).join("\n"),
        );
        expect(failed).toContain("FAIL noop · slugify t1");
        expect(failed).toContain('reason: check "tests" failed');
    });

    it("formats timings in per-trial lines and the console leaderboard", () => {
        const timings = {
            sandboxMs: 300,
            setupMs: 50,
            agentMs: 1000,
            protectMs: 100,
            checksMs: 900,
            diffMs: 150,
        };
        const lines = stripAnsi(
            formatTrialLines(
                makeTrial({
                    agent: "oracle",
                    taskId: "slugify",
                    trial: 2,
                    passed: true,
                    durationMs: 2500,
                    timings,
                }),
            ).join("\n"),
        );
        expect(lines).toContain("PASS oracle · slugify t2 · 2.5s (agent 1.0s)");

        const run = makeRun([
            makeTrial({ agent: "oracle", taskId: "slugify", passed: true, durationMs: 2500, timings }),
            makeTrial({ agent: "legacy", taskId: "slugify", passed: true, durationMs: 1500 }),
        ]);
        const rows = buildConsoleLeaderboard(run);
        expect(rows.find((row) => row.agent === "oracle")).toMatchObject({
            avgDurationMs: 2500,
            avgAgentDurationMs: 1000,
        });
        expect(rows.find((row) => row.agent === "legacy")).toMatchObject({
            avgDurationMs: 1500,
            avgAgentDurationMs: null,
        });
        const summary = stripAnsi(formatRunSummary(run));
        expect(summary).toContain("Avg agent / total");
        expect(summary).toContain("1.0s / 2.5s");
        expect(summary).toContain("2/2 trials passed (100.0%)");
    });

    it("builds a sorted console leaderboard that hides unknown cost and tokens", () => {
        const tidy = makeRun([
            makeTrial({
                agent: "zeta",
                taskId: "a",
                passed: false,
                agentOutcome: makeOutcome(),
            }),
            makeTrial({
                agent: "alpha",
                taskId: "a",
                passed: true,
                agentOutcome: makeOutcome({
                    tokens: { inputTokens: 1500, outputTokens: 500 },
                    costUsd: 0.0125,
                }),
            }),
        ]);
        const rows = buildConsoleLeaderboard(tidy);
        expect(rows.map((row) => row.agent)).toEqual(["alpha", "zeta"]);
        expect(rows[0]).toMatchObject({
            passRate: 1,
            passed: 1,
            trials: 1,
            tokens: "1.5k / 500",
            cost: "$0.01 (1/1)",
            errors: 0,
        });
        expect(rows[1]).toMatchObject({
            passRate: 0,
            passed: 0,
            tokens: "-",
            cost: "— (0/1)",
            costAvailable: false,
        });

        const summary = stripAnsi(formatRunSummary(tidy));
        expect(summary).toContain("1/2 trials passed (50.0%)");
        expect(summary).toContain("alpha");
    });
});

describe("deferred attempts in reports", () => {
    const deferred = makeTrial({
        agent: "alpha",
        taskId: "quota-task",
        trial: 1,
        passed: false,
        status: "deferred",
        error: "Quota/rate limit (matched \"Free usage limit\"): Error: Free usage limit reached",
        agentOutcome: makeOutcome({
            status: "error",
            error: "quota",
            tokens: { inputTokens: 9999, outputTokens: 9999 },
            costUsd: 99,
        }),
    });

    it("renders DEFERRED separately and excludes deferred attempts from every report metric", () => {
        const clean = makeRun(
            [
                makeTrial({
                    agent: "alpha",
                    taskId: "ok-task",
                    passed: true,
                    agentOutcome: makeOutcome({
                        tokens: { inputTokens: 1200, outputTokens: 300 },
                        costUsd: 0.004,
                    }),
                }),
            ],
            { id: "clean-run" },
        );
        const withDeferred = makeRun(
            [
                makeTrial({
                    agent: "alpha",
                    taskId: "ok-task",
                    passed: true,
                    agentOutcome: makeOutcome({
                        tokens: { inputTokens: 1200, outputTokens: 300 },
                        costUsd: 0.004,
                    }),
                }),
                deferred,
            ],
            {
                id: "deferred-run",
                deferredAttempts: [deferred],
                resumedTimes: 2,
            },
        );

        const html = renderReport(withDeferred);
        // Same scored numbers as the clean run: 100%, $0.0040, 1.5k tokens.
        expect(html).toContain("1 of 1 trials passed");
        expect(html).toContain("100.0%");
        expect(html).toContain("$0.0040");
        expect(html).toContain("1.2k");
        expect(html).not.toContain("$99.00");
        expect(html).not.toContain("20.0k");
        // Deferred attempts get their own history section and pill, never a FAIL row.
        expect(html).toContain("Deferred attempts");
        expect(html).toContain("class=\"pill mid\">DEFERRED</span>");
        expect(html).toContain("quota-task");
        expect(html).toContain("excluded from every metric");
        expect(html).toContain("Resumed 2 times from a checkpoint");
        expect(html).not.toContain("data-status=\"deferred\"");
        expect(html).not.toContain("1 of 2 trials passed");
        expect(html).toContain("<option value=\"deferred\">Deferred</option>");

        // Runs without deferred attempts keep the exact same metrics and no history section.
        expect(renderReport(clean)).toContain("1 of 1 trials passed");
        expect(renderReport(clean)).not.toContain("Deferred attempts");
    });

    it("falls back to passed for legacy trials saved without a status field", () => {
        const legacy = makeTrial({ agent: "alpha", taskId: "old-task", passed: true });
        delete (legacy as Partial<TrialResult>).status;
        const html = renderReport(makeRun([legacy], { id: "legacy-run" }));
        expect(html).toContain('data-status="passed"');
        expect(html).not.toContain('data-status="undefined"');
    });

    it("shows DEFERRED badges in the console and keeps deferred attempts out of the leaderboard", () => {
        const lines = formatTrialLines(deferred).map(stripAnsi);
        expect(lines[0]).toContain("DEFERRED alpha · quota-task t1");
        expect(lines[0]).not.toContain("FAIL");
        expect(lines.join("\n")).toContain("reason: Quota/rate limit");

        const run = makeRun(
            [
                makeTrial({
                    agent: "alpha",
                    taskId: "ok-task",
                    passed: true,
                    agentOutcome: makeOutcome({ costUsd: 0.01 }),
                }),
                deferred,
            ],
            { id: "console-deferred", deferredAttempts: [deferred] },
        );
        const rows = buildConsoleLeaderboard(run);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ agent: "alpha", passed: 1, trials: 1, passRate: 1, errors: 0 });
        const summary = stripAnsi(formatRunSummary(run));
        expect(summary).toContain("1/1 trials passed (100.0%)");
        expect(summary).toContain("1 deferred attempt (not scored)");
        expect(summary).toContain("$0.01");
    });
});
