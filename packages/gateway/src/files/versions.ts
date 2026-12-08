import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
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

/**
 * Every git call here runs with `--literal-pathspecs`: a path after `--` names
 * exactly that file. Without it a file called `*.md` or `:(glob)**` is a pattern,
 * and `log` would answer with other files' commits, `add` and `commit` would
 * stage and commit them.
 */
function runGit(homePath: string, args: string[], maxBuffer: number): Promise<GitResult> {
  return new Promise((resolvePromise, reject) => {
    execFile("git", ["--literal-pathspecs", ...args], {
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
/**
 * `followRenames: false` keeps history to the current path only. The app file
 * bridge uses it: an earlier name may sit under a path the app's policy refuses
 * (a rename out of `system/`), and the owner Files policy is broader.
 */
export interface FileVersionsOptions { followRenames?: boolean }

export function createFileVersions(homePath: string, options: FileVersionsOptions = {}) {
  const followRenames = options.followRenames ?? true;
  async function list(path: string, limit = 20): Promise<FileVersionsResponse> {
    const safe = checkedPath(homePath, path, false);
    if (!(await hasHistory(homePath))) return { status: "no_history", path: safe };
    let output: string;
    try {
      output = (await runGit(homePath, [
        "log", ...(followRenames ? ["--follow"] : []), `-n`, String(Math.min(100, Math.max(1, limit))),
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

  /**
   * The file's name at `commit`: `list()` follows renames, so an older version
   * may live under an earlier name. Null when the file's history has no such commit.
   */
  async function pathAtCommit(safe: string, commit: string): Promise<string | null> {
    let output: string;
    try {
      // -z: names come NUL-separated and unquoted (git quotes non-ASCII names otherwise).
      output = (await runGit(homePath, ["log", "-z", "--follow", "-n", "100", "--name-only", `--format=${RECORD}%H`, "--", safe], LOG_MAX_BUFFER)).stdout.toString("utf8");
    } catch (error: unknown) {
      console.warn("[file-versions] Rename lookup failed:", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
    for (const record of output.split(RECORD)) {
      const [hash, ...rest] = record.split(/[\n\0]/).map((line) => line.trim()).filter(Boolean);
      if (hash && hash.startsWith(commit) && rest[0]) return rest[0];
    }
    return null;
  }

  async function read(path: string, commit: string): Promise<Buffer> {
    const safe = checkedPath(homePath, path, false);
    if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new FileVersionsError("not_found");
    if (!(await hasHistory(homePath))) throw new FileVersionsError("no_history");
    const show = (name: string) => runGit(homePath, ["show", `${commit}:${name}`], VERSION_READ_MAX_BYTES).then((result) => result.stdout);
    try {
      return await show(safe);
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === 128) {
        if (!followRenames) throw new FileVersionsError("not_found");
        // Listed versions from before a rename live under the earlier name; it must pass the same path checks.
        const earlier = await pathAtCommit(safe, commit);
        if (!earlier || earlier === safe) throw new FileVersionsError("not_found");
        const checked = checkedPath(homePath, earlier, false);
        try {
          return await show(checked);
        } catch (renamedError: unknown) {
          if ((renamedError as { code?: unknown }).code === 128) throw new FileVersionsError("not_found");
          throw renamedError;
        }
      }
      if ((error as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new FileVersionsError("too_large");
      console.warn("[file-versions] Read failed:", error instanceof Error ? error.name : "UnknownError");
      throw new FileVersionsError("unavailable");
    }
  }

  /** Commits the file's current bytes when they differ from HEAD, so unsaved edits become a version first. */
  async function saveCurrent(safe: string): Promise<void> {
    try {
      await runGit(homePath, ["diff", "--quiet", "HEAD", "--", safe], 1024);
      const tracked = await runGit(homePath, ["ls-files", "--error-unmatch", "--", safe], 1024).then(() => true, () => false);
      if (tracked) return;
    } catch (error: unknown) {
      // `diff --quiet` exits 1 when the working file differs: that is the case to save.
      if ((error as { code?: unknown }).code !== 1) throw error;
    }
    await runGit(homePath, ["add", "--", safe], 1024);
    await runGit(homePath, ["commit", "-m", `Saved ${safe} before restoring`, "--", safe], 64 * 1024);
  }

  /**
   * The restore target must be a real file (or nothing) whose real parent is inside the real home:
   * a symlink there, dangling or not, could otherwise point the write anywhere.
   */
  async function verifiedTarget(full: string): Promise<void> {
    try {
      const info = await lstat(full);
      if (info.isSymbolicLink() || !info.isFile()) throw new FileVersionsError("invalid_path");
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const [realParent, realHome] = await Promise.all([realpath(dirname(full)), realpath(homePath)]);
    if (realParent !== realHome && !realParent.startsWith(`${realHome}${sep}`)) throw new FileVersionsError("invalid_path");
  }

  /** Replaces the file through a sibling temp file and a rename, which never follows a link at the target. */
  async function writeAtomically(full: string, data: Buffer): Promise<void> {
    const temp = join(dirname(full), `.restore-${randomBytes(6).toString("hex")}`);
    await writeFile(temp, data, { flag: "wx" });
    try {
      await rename(temp, full);
    } catch (error: unknown) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  async function restore(path: string, commit: string): Promise<{ commit: string }> {
    const safe = checkedPath(homePath, path, true);
    const content = await read(safe, commit);
    const full = resolveWithinHome(homePath, safe);
    if (!full) throw new FileVersionsError("invalid_path");
    await verifiedTarget(full);
    // 1. Keep what is there now as a version (uncommitted edits are never lost).
    try {
      await saveCurrent(safe);
    } catch (error: unknown) {
      console.warn("[file-versions] Saving the current version failed:", error instanceof Error ? error.name : "UnknownError");
      throw new FileVersionsError("unavailable");
    }
    const previous = await readFile(full).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    // 2. Write the old bytes and commit them; a failed commit puts the current bytes back.
    await writeAtomically(full, content);
    try {
      await runGit(homePath, ["add", "--", safe], 1024);
      await runGit(homePath, ["commit", "--allow-empty", "-m", `Restored ${safe} from ${commit.slice(0, 7)}`, "--", safe], 64 * 1024);
      const head = (await runGit(homePath, ["rev-parse", "HEAD"], 1024)).stdout.toString("utf8").trim();
      return { commit: head };
    } catch (error: unknown) {
      console.warn("[file-versions] Restore commit failed:", error instanceof Error ? error.name : "UnknownError");
      if (previous !== null) await writeAtomically(full, previous);
      throw new FileVersionsError("unavailable");
    }
  }

  return { list, read, restore };
}
