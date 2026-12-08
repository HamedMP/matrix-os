import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { FileVersion, FileVersionsResponse } from "@matrix-os/contracts";
import { GIT_ENV } from "../git-env.js";
import { OwnerFileLockBusyError, withOwnerFilePublishLock } from "../owner-file-mutations.js";
import { isDeniedFileApiMutationPath, isDeniedFileApiPath, resolveWithinHome } from "../path-security.js";

const GIT_TIMEOUT_MS = 5_000;
/** Linux lets a path name an entry of an open directory; that is this file's stand-in for `openat`. */
const DESCRIPTOR_RELATIVE = process.platform === "linux";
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
   * Opens the target's parent directory by walking down from the real home, one
   * component at a time, never following a symlink (`O_NOFOLLOW | O_DIRECTORY`).
   *
   * On Linux each component is opened relative to the directory opened before it
   * (`/proc/self/fd/<n>/<name>`, the closest Node has to `openat`), so no step
   * resolves a pathname another process could have swapped. Elsewhere there is no
   * such handle-relative open: each component is opened by its pathname so far,
   * which refuses a symlink at that component but re-resolves the ones above it.
   */
  async function openParent(full: string): Promise<{ handle: FileHandle; path: string }> {
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    let handle: FileHandle | null = null;
    try {
      let path = await realpath(homePath);
      handle = await open(path, flags);
      for (const part of relative(homePath, dirname(full)).split(sep).filter(Boolean)) {
        path = join(path, part);
        const next = await open(DESCRIPTOR_RELATIVE ? `/proc/self/fd/${handle.fd}/${part}` : path, flags);
        await handle.close();
        handle = next;
      }
      return { handle, path };
    } catch (error: unknown) {
      await handle?.close();
      if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new FileVersionsError("invalid_path");
      throw error;
    }
  }

  /**
   * Pins the restore target's parent directory: found without following any
   * symlink and held open, so its inode cannot be reused while the restore runs.
   * On Linux every later read, write and rename goes through that open directory
   * (`/proc/self/fd/<n>/<name>`), so replacing a folder on the way cannot
   * redirect them. Elsewhere Node offers no descriptor-relative file operation:
   * they use the pathname, and `verify()` walks it again and compares the device
   * and inode right before each one, which leaves the instant between that check
   * and the system call. `verify()` runs on Linux too, and a restore whose parent
   * is no longer where it was is refused.
   */
  async function pinParent(full: string) {
    const { handle, path } = await openParent(full);
    const verify = async () => {
      const now = await openParent(full);
      try {
        const [held, walked] = await Promise.all([handle.stat(), now.handle.stat()]);
        if (held.dev !== walked.dev || held.ino !== walked.ino) throw new FileVersionsError("invalid_path");
      } finally {
        await now.handle.close();
      }
    };
    const base = DESCRIPTOR_RELATIVE ? `/proc/self/fd/${handle.fd}` : path;
    const target = `${base}/${basename(full)}`;
    return {
      verify,
      close: () => handle.close(),
      /** The target must be a regular file or absent: a symlink there, dangling or not, is refused. */
      async checkTarget(): Promise<void> {
        const info = await lstat(target).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        });
        if (info && !info.isFile()) throw new FileVersionsError("invalid_path");
      },
      /** The target's current bytes, read without following a link; null when it is absent. */
      async read(): Promise<Buffer | null> {
        await verify();
        let file;
        try {
          file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        } catch (error: unknown) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new FileVersionsError("invalid_path");
          throw error;
        }
        try {
          if (!(await file.stat()).isFile()) throw new FileVersionsError("invalid_path");
          return await file.readFile();
        } finally {
          await file.close();
        }
      },
      /** Replaces the target through a sibling temp file and a rename, which never follows a link at the target. */
      async write(data: Buffer): Promise<void> {
        const temp = `${base}/.restore-${randomBytes(6).toString("hex")}`;
        await verify();
        await writeFile(temp, data, { flag: "wx" });
        try {
          await verify();
          await rename(temp, target);
        } catch (error: unknown) {
          await rm(temp, { force: true }).catch((cleanupError: unknown) => {
            console.warn("[file-versions] Temp file cleanup failed:", cleanupError instanceof Error ? cleanupError.name : "UnknownError");
          });
          throw error;
        }
      },
    };
  }

  async function restore(path: string, commit: string): Promise<{ commit: string }> {
    const safe = checkedPath(homePath, path, true);
    const content = await read(safe, commit);
    const full = resolveWithinHome(homePath, safe);
    if (!full) throw new FileVersionsError("invalid_path");
    const parent = await pinParent(full);
    try {
      await parent.verify();
      await parent.checkTarget();
      // The file's publish lock (the one sync and app saves take before replacing a file) is held
      // from the snapshot of the current version until the restore is committed or rolled back:
      // a save cannot land after the snapshot and be overwritten without ever reaching history.
      // The section runs a few local git commands, each bounded by GIT_TIMEOUT_MS; a writer that
      // waits longer than its own lock timeout gets a retryable busy answer.
      return await withOwnerFilePublishLock(homePath, full, async (lock) => {
        // 1. Keep what is there now as a version (uncommitted edits are never lost).
        try {
          await saveCurrent(safe);
        } catch (error: unknown) {
          console.warn("[file-versions] Saving the current version failed:", error instanceof Error ? error.name : "UnknownError");
          throw new FileVersionsError("unavailable");
        }
        const previous = await parent.read();
        // 2. Write the old bytes and commit them; a failed commit puts the current bytes back.
        await lock.assertHeld();
        await parent.write(content);
        try {
          await runGit(homePath, ["add", "--", safe], 1024);
          await runGit(homePath, ["commit", "--allow-empty", "-m", `Restored ${safe} from ${commit.slice(0, 7)}`, "--", safe], 64 * 1024);
          const head = (await runGit(homePath, ["rev-parse", "HEAD"], 1024)).stdout.toString("utf8").trim();
          return { commit: head };
        } catch (error: unknown) {
          console.warn("[file-versions] Restore commit failed:", error instanceof Error ? error.name : "UnknownError");
          // The rollback goes through the same pinned parent, and is refused like the write if it changed
          // or if the lock was lost (another writer may have published since).
          if (previous !== null) {
            await lock.assertHeld();
            await parent.write(previous);
          }
          throw new FileVersionsError("unavailable");
        }
      });
    } catch (error: unknown) {
      if (error instanceof OwnerFileLockBusyError) throw new FileVersionsError("unavailable");
      throw error;
    } finally {
      await parent.close();
    }
  }

  return { list, read, restore };
}
