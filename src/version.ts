import { readFileSync } from "node:fs";

/** Lee la versión de package.json (funciona tanto desde src/ con tsx como desde dist/). */
export function getVersion(): string {
    try {
        const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
        const parsed = JSON.parse(raw) as { version?: unknown };
        return typeof parsed.version === "string" ? parsed.version : "0.0.0";
    } catch {
        return "0.0.0";
    }
}
