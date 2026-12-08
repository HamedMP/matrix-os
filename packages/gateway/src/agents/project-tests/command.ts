import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectTestFailure } from "@matrix-os/contracts/agents-orchestration";
import type { TestFramework } from "./report.js";

const MAX_RERUN_FILES = 50;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

async function testScript(dir: string): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(join(dir, "package.json"), "utf8");
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return null;
    throw error;
  }
  try {
    const script = (JSON.parse(text) as { scripts?: { test?: unknown } } | null)?.scripts?.test;
    return typeof script === "string" && script.trim() && !/no test specified/i.test(script) ? script : null;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * The project's own test command, as argv (never a shell): its package.json `test`
 * script through the package manager its lockfile names, else pytest for Python.
 */
export async function detectTestCommand(dir: string): Promise<string[] | null> {
  if (await testScript(dir)) {
    if (await exists(join(dir, "pnpm-lock.yaml"))) return ["pnpm", "test"];
    if (await exists(join(dir, "bun.lock")) || await exists(join(dir, "bun.lockb"))) return ["bun", "run", "test"];
    if (await exists(join(dir, "yarn.lock"))) return ["yarn", "test"];
    return ["npm", "test"];
  }
  for (const marker of ["pyproject.toml", "pytest.ini", "tox.ini"]) {
    if (await exists(join(dir, marker))) return ["pytest"];
  }
  return null;
}

/** A failure location is passed as a plain relative path: no options, no parent segments. */
function safeFile(file: string | null): file is string {
  return Boolean(file) && !file!.startsWith("-") && !file!.startsWith("/") && !file!.split(/[\\/]/).includes("..");
}

/** The command with only the failed files (pytest: node ids), or null when no failure has a usable file. */
export function failedOnlyCommand(command: readonly string[], framework: TestFramework | null, failures: readonly ProjectTestFailure[]): string[] | null {
  if (failures.length === 0 || failures.some((entry) => entry.file !== null && !safeFile(entry.file))) return null;
  if (framework === "pytest") {
    const ids = [...new Set(failures.filter((entry) => safeFile(entry.file) && !entry.name.startsWith("-")).map((entry) => `${entry.file}::${entry.name}`))];
    return ids.length ? [...command, ...ids.slice(0, MAX_RERUN_FILES)] : null;
  }
  const files = [...new Set(failures.map((entry) => entry.file).filter(safeFile))];
  if (files.length === 0) return null;
  // npm and pnpm pass script arguments after "--"; yarn and bun run pass them as they are.
  const separator = command[0] === "npm" || command[0] === "pnpm" ? ["--"] : [];
  return [...command, ...separator, ...files.slice(0, MAX_RERUN_FILES)];
}
