import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { CatalogCheck, CheckRule } from "@matrix-os/contracts/academy";

/** Files a check reads are capped; a bigger file fails its rule instead of being read whole. */
export const MAX_CHECK_FILE_BYTES = 256 * 1024;

type RuleOutcome = "pass" | "fail";

/**
 * Resolves `path` inside `root`, refusing absolute paths, `..` escapes and symlinks anywhere on the way,
 * so an exercise cannot point a check at files outside its worktree.
 */
async function resolveInside(root: string, path: string): Promise<string | null> {
  if (isAbsolute(path) || path.includes("\0")) return null;
  const base = await realpath(root);
  const target = resolve(base, path);
  const rel = relative(base, target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  let current = base;
  for (const part of rel.split(sep)) {
    current = resolve(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) return null;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return target;
      throw error;
    }
  }
  return target;
}

async function readCapped(file: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(file, "r");
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR") return null;
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAX_CHECK_FILE_BYTES) return null;
    const buffer = Buffer.alloc(stats.size);
    await handle.read(buffer, 0, stats.size, 0);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

async function evaluate(root: string, rule: CheckRule): Promise<RuleOutcome> {
  const file = await resolveInside(root, rule.path);
  if (!file) return "fail";
  const text = await readCapped(file);
  if (rule.kind === "file_exists") return text === null ? "fail" : "pass";
  if (text === null) return "fail";
  const found = text.toLowerCase().includes(rule.text.toLowerCase());
  return (rule.kind === "file_contains" ? found : !found) ? "pass" : "fail";
}

export type ChecksOutcome = { status: "passed"; criteria: string[] } | { status: "failed"; failedCriteria: string[] } | { status: "couldnt_run" };

/** Runs every check of a lesson in the exercise worktree. A missing worktree or an I/O error is "couldn't run", never a fail. */
export async function runChecks(worktree: string, checks: readonly CatalogCheck[]): Promise<ChecksOutcome> {
  try {
    const stats = await lstat(worktree);
    if (!stats.isDirectory()) return { status: "couldnt_run" };
    const failed: string[] = [];
    for (const check of checks) {
      if ((await evaluate(worktree, check.rule)) === "fail") failed.push(check.label);
    }
    return failed.length > 0 ? { status: "failed", failedCriteria: failed } : { status: "passed", criteria: checks.map((check) => check.label) };
  } catch (error: unknown) {
    console.warn("[academy] check could not run:", error instanceof Error ? error.name : "unknown_error");
    return { status: "couldnt_run" };
  }
}
