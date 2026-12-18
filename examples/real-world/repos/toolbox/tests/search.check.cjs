"use strict";

/*
 * Benchmark check for the `toolsbox-accent-search` task.
 * Renders the real EJS views, runs the page scripts inside jsdom and drives
 * the home search and the sidebar search like a user would.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ejs = require("ejs");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "tools.json"), "utf8"));
const ALL_TOOLS = DATA.categories.flatMap((category) =>
    category.tools.map((tool) => ({ tool, category }))
);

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

function render(template, extra) {
    const file = path.join(ROOT, "views", template);
    let html = "";
    ejs.renderFile(file, { app: DATA.app, categories: DATA.categories, ...extra }, {}, (error, output) => {
        if (error) throw error;
        html = output;
    });
    return html;
}

function loadPage(html) {
    const dom = new JSDOM(html, {
        url: "http://localhost/",
        runScripts: "outside-only",
        pretendToBeVisual: true,
    });
    const { window } = dom;
    if (typeof window.matchMedia !== "function") {
        window.matchMedia = () => ({
            matches: false,
            addEventListener() {},
            removeEventListener() {},
        });
    }
    const sources = [...window.document.querySelectorAll("script[src]")]
        .map((script) => script.getAttribute("src"))
        .filter((src) => src && src.startsWith("/js/"));
    const code = sources
        .map((src) => fs.readFileSync(path.join(ROOT, "public", src.replace(/^\/+/, "")), "utf8"))
        .join("\n;\n");
    window.eval(code);
    return dom;
}

function sorted(values) {
    return [...values].sort((a, b) => a.localeCompare(b, "es"));
}

test("home search matches accents and category names", () => {
    const dom = loadPage(render("index.ejs", { title: DATA.app.name }));
    const { document, Event } = dom.window;
    const input = document.getElementById("tool-search");
    const empty = document.getElementById("search-empty");

    const search = (query) => {
        input.value = query;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return [...document.querySelectorAll(".tool-card")]
            .filter((card) => card.style.display !== "none")
            .map((card) => card.querySelector("h3").textContent.trim());
    };

    assert.deepEqual(sorted(search("contrasena")), ["Generador de contraseñas"]);
    assert.deepEqual(sorted(search("diseno")), sorted(["Selector de colores", "Generador de paletas"]));
    assert.deepEqual(
        sorted(search("imagenes")),
        sorted(["PDF a imágenes", "Comprimir imágenes", "Redimensionar imágenes", "Convertir imágenes"])
    );
    assert.deepEqual(sorted(search("conversores")), ["Conversor de unidades"]);
    assert.deepEqual(sorted(search("finanzas")), ["Conversor de monedas"]);

    const none = search("zzzz-no-existe");
    assert.equal(none.length, 0, "gibberish query should show no tools");
    assert.equal(empty.hidden, false, "empty-state message should be visible");
    const visibleSections = [...document.querySelectorAll(".category-section")]
        .filter((section) => section.style.display !== "none");
    assert.equal(visibleSections.length, 0, "categories without matches should be hidden");

    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal(
        [...document.querySelectorAll(".tool-card")].filter((card) => card.style.display !== "none").length,
        ALL_TOOLS.length,
        "clearing the query should show every tool again"
    );
    assert.equal(empty.hidden, true, "empty-state message should hide when the query is cleared");
});

test("sidebar search works on the calculator page and matches accents", () => {
    const entry = ALL_TOOLS.find(({ tool }) => tool.id === "calculator");
    assert.ok(entry, "calculator tool should exist in data/tools.json");
    const dom = loadPage(
        render("tools/calculator.ejs", {
            title: entry.tool.name,
            tool: entry.tool,
            category: entry.category,
        })
    );
    const { document, Event } = dom.window;
    const button = document.querySelector(".sidebar-search-button");
    const panel = document.querySelector(".sidebar-search");
    const input = document.querySelector(".sidebar-search-input");
    const results = document.querySelector(".sidebar-search-results");
    const close = document.querySelector(".sidebar-search-close");

    assert.ok(button && panel && input && results, "sidebar search markup should be rendered");
    button.click();
    assert.equal(panel.hidden, false, "clicking Buscar should open the sidebar search panel");

    const search = (query) => {
        input.value = query;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return [...results.querySelectorAll(".sidebar-tool")].map((item) => item.textContent.trim());
    };

    assert.deepEqual(sorted(search("contrasena")), ["Generador de contraseñas"]);
    assert.deepEqual(sorted(search("diseno")), sorted(["Selector de colores", "Generador de paletas"]));
    assert.deepEqual(
        sorted(search("imagenes")),
        sorted(["PDF a imágenes", "Comprimir imágenes", "Redimensionar imágenes", "Convertir imágenes"])
    );
    assert.deepEqual(sorted(search("conversores")), ["Conversor de unidades"]);
    assert.deepEqual(sorted(search("finanzas")), ["Conversor de monedas"]);

    const none = search("zzzz-no-existe");
    assert.equal(none.length, 0, "gibberish query should show no sidebar results");
    assert.match(results.textContent, /No encontramos ninguna herramienta/);

    close.click();
    assert.equal(panel.hidden, true, "close button should hide the panel");
    assert.equal(input.value, "", "close button should clear the input");
    assert.equal(results.textContent.trim(), "", "close button should clear the results");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
