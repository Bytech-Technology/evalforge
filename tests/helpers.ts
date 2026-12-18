import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const created: string[] = [];

/** Crea un directorio temporal que se borra automáticamente al terminar la suite. */
export async function tempDir(prefix = "evalforge-test-"): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    created.push(dir);
    return dir;
}

export async function cleanupTempDirs(): Promise<void> {
    await Promise.all(
        created.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
    );
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
    for (const [rel, content] of Object.entries(files)) {
        const dest = path.join(root, rel);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, content, "utf8");
    }
}

export { mkdir, rm, writeFile };
