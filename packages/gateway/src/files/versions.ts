import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { relative } from "node:path";
import type { FileVersion, FileVersionsResponse } from "@matrix-os/contracts";
import { GIT_ENV } from "../git-env.js";
import { isDeniedFileApiMutationPath, isDeniedFileApiPath, resolveWithinHome } from "../path-security.js";

const GIT_TIMEOUT_MS = 5_000;
const LOG_MAX_BUFFER = 256 * 1024;
export const VERSION_READ_MAX_BYTES = 10 * 1024 * 1024;
const FIELD = "\u001f";
const RECORD = "\u001e";

export class FileVersionsError extends Error {
  constructor(readonly code: "invalid_path" | "not_found" | "no_history" | "too_large" | "unavailable") {
    super(`File versions: ${code}`);
    this.name = "FileVersionsError";
  }
}

interface GitResult {
  stdout: Buffer;
}

function runGit(homePath: string, args: string[], maxBuffer: number): Promise<GitResult> {
  return new Promise((resolvePromise, reject) => {
    execFile("git", args, {
      cwd: homePath,
      env: { ...process.env, ...GIT_ENV, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      timeout: GIT_TIMEOUT_MS,
      maxBuffer,
      encoding: "buffer",
      windowsHide: true,
    }, (error, stdout) => {
      if (error) reject(error);
      else resolvePromise({ stdout });
    });
  });
}

/** A home-relative path the Files API may read (and, for restore, write). */
function checkedPath(homePath: string, path: string, write: boolean): string {
  const full = resolveWithinHome(homePath, path);
  if (!full || isDeniedFileApiPath(homePath, path) || (write && isDeniedFileApiMutationPath(homePath, path))) {
    throw new FileVersionsError("invalid_path");
  }
  const normalized = relative(homePath, full);
  if (!normalized || normalized.startsWith("..")) throw new FileVersionsError("invalid_path");
  return normalized;
}

async function hasHistory(homePath: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(homePath, ["rev-parse", "--is-inside-work-tree"], 1024);
    return stdout.toString("utf8").trim() === "true";
  } catch (error: unknown) {
    // Not a repository (exit 128) is the designed "no versions yet" state; anything else is a failure.
    if ((error as { code?: unknown }).code === 128) return false;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new FileVersionsError("unavailable");
  }
}

/**
 * F-6: list, read and restore a file's versions from the home's git history.
 * Restore writes the exact bytes of that version and commits, so the restore is
 * itself a version (undoable). A home with no history says so explicitly.
 */
export function createFileVersions(homePath: string) {
  async function list(path: string, limit = 20): Promise<FileVersionsResponse> {
    const safe = checkedPath(homePath, path, false);
    if (!(await hasHistory(homePath))) return { status: "no_history", path: safe };
    let output: string;
    try {
      output = (await runGit(homePath, [
        "log", "--follow", `-n`, String(Math.min(100, Math.max(1, limit))),
        `--format=%H${FIELD}%s${FIELD}%aI${FIELD}%an${RECORD}`, "--", safe,
      ], LOG_MAX_BUFFER)).stdout.toString("utf8");
    } catch (error: unknown) {
      console.warn("[file-versions] Log failed:", error instanceof Error ? error.name : "UnknownError");
      throw new FileVersionsError("unavailable");
    }
    const versions: FileVersion[] = output.split(RECORD).map((record) => record.trim()).filter(Boolean).flatMap((record) => {
      const [commit, message = "", date = "", author = ""] = record.split(FIELD);
      return commit && /^[0-9a-f]{40}$/.test(commit)
        ? [{ commit, message: message.slice(0, 512), date, author: author.slice(0, 256) }]
        : [];
    });
    return { status: "ok", path: safe, versions };
  }

  async function read(path: string, commit: string): Promise<Buffer> {
    const safe = checkedPath(homePath, path, false);
    if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new FileVersionsError("not_found");
    if (!(await hasHistory(homePath))) throw new FileVersionsError("no_history");
    try {
      return (await runGit(homePath, ["show", `${commit}:${safe}`], VERSION_READ_MAX_BYTES)).stdout;
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === 128) throw new FileVersionsError("not_found");
      if ((error as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new FileVersionsError("too_large");
      console.warn("[file-versions] Read failed:", error instanceof Error ? error.name : "UnknownError");
      throw new FileVersionsError("unavailable");
    }
  }

  async function restore(path: string, commit: string): Promise<{ commit: string }> {
    const safe = checkedPath(homePath, path, true);
    const content = await read(safe, commit);
    const full = resolveWithinHome(homePath, safe);
    if (!full) throw new FileVersionsError("invalid_path");
    await writeFile(full, content);
    try {
      await runGit(homePath, ["add", "--", safe], 1024);
      await runGit(homePath, ["commit", "--allow-empty", "-m", `Restored ${safe} from ${commit.slice(0, 7)}`, "--", safe], 64 * 1024);
      const head = (await runGit(homePath, ["rev-parse", "HEAD"], 1024)).stdout.toString("utf8").trim();
      return { commit: head };
    } catch (error: unknown) {
      console.warn("[file-versions] Restore commit failed:", error instanceof Error ? error.name : "UnknownError");
      throw new FileVersionsError("unavailable");
    }
  }

  return { list, read, restore };
}
