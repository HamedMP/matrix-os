/**
 * Cross-process advisory lock for one file in an owner's home.
 *
 * The gateway (app file saves, office documents, the home mirror) and the
 * Matrix sync daemon are separate writers of the same files. Each one checks a
 * file's version and then replaces it; without a shared lock another writer
 * can land between the check and the replace and be overwritten silently.
 * Every writer that takes this lock around "check version, then replace"
 * sees the other's change at its check instead.
 *
 * - One lock file per target, `<lockRoot>/.cache/matrix-file-locks/<sha256 of
 *   the target's canonical path>.lock`, created exclusively (`O_EXCL`,
 *   `O_NOFOLLOW`, mode 0600) and holding `{ pid, token, at }`. `.cache` is
 *   ignored by both sync engines and refused by the app file API.
 * - The critical section must stay short (a stat and a rename): no network
 *   calls and no large I/O while holding it.
 * - A lock is stale when its pid is dead or its file is older than `staleMs`.
 *   Removing a lock file, to reclaim a stale one or to release one's own,
 *   happens only under that lock's `.guard` file, also created exclusively,
 *   after re-reading that the content is still the one judged. While the
 *   guard is held nobody else can remove the lock file and nobody can create
 *   one (it still exists), so a fresh lock is never removed by mistake.
 * - Waiting is bounded: past `timeoutMs` the caller gets
 *   `OwnerFileLockBusyError` and must not write unlocked.
 */
import { randomBytes, createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export const OWNER_FILE_LOCK_DIR = ".cache/matrix-file-locks";
export const OWNER_FILE_LOCK_TIMEOUT_MS = 5_000;
export const OWNER_FILE_LOCK_STALE_MS = 30_000;
/** A guard section lasts microseconds; one this old belongs to a dead or hung writer. */
const GUARD_STALE_MS = 5_000;
const MAX_LOCK_FILE_BYTES = 256;
const SWEEP_INTERVAL_MS = 10 * 60_000;
const MAX_SWEPT_ROOTS = 64;
const LOCK_SUFFIX = ".lock";
const GUARD_SUFFIX = ".guard";
const LOCK_NAME = /^[0-9a-f]{64}\.(lock|guard)$/;

export class OwnerFileLockBusyError extends Error {
  readonly code = "owner_file_lock_busy";
  readonly status = 503;
  constructor() {
    super("Owner file lock is busy");
    this.name = "OwnerFileLockBusyError";
  }
}

export interface OwnerFileLockOptions {
  /** Longest wait for the lock before `OwnerFileLockBusyError`. */
  timeoutMs?: number;
  /** Age after which a lock is reclaimed even when its pid looks alive. */
  staleMs?: number;
}

interface Holder { pid: number; token: string }
interface Seen { text: string; holder: Holder | null; mtimeMs: number }

function errno(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

function parseHolder(text: string): Holder | null {
  try {
    const value = JSON.parse(text) as Partial<Holder>;
    return Number.isSafeInteger(value.pid) && (value.pid as number) > 0 && typeof value.token === "string"
      ? { pid: value.pid as number, token: value.token }
      : null;
  } catch (error: unknown) {
    // A lock being written right now reads as empty or partial JSON.
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // EPERM: the process exists but belongs to another user.
    return errno(error) !== "ESRCH";
  }
}

function isStale(seen: Seen, staleMs: number): boolean {
  return (seen.holder !== null && !isAlive(seen.holder.pid)) || Date.now() - seen.mtimeMs > staleMs;
}

async function readSeen(path: string): Promise<Seen | null> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error: unknown) {
    if (errno(error) === "ENOENT") return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("owner file lock is not a regular file");
    const buffer = Buffer.alloc(MAX_LOCK_FILE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_LOCK_FILE_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    return { text, holder: parseHolder(text), mtimeMs: info.mtimeMs };
  } finally {
    await handle.close();
  }
}

/** Creates `path` with `text` unless it exists. */
async function createExclusive(path: string, text: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (error: unknown) {
    if (errno(error) === "EEXIST") return false;
    throw error;
  }
  try { await handle.writeFile(text); }
  finally { await handle.close(); }
  return true;
}

async function removeFile(path: string): Promise<void> {
  try { await rm(path); }
  catch (error: unknown) {
    if (errno(error) !== "ENOENT") throw error;
  }
}

/** The canonical location of `path`: its parent's real path plus its own name, so a final symlink is not followed. */
async function canonicalTarget(path: string): Promise<string> {
  const absolute = resolve(path);
  const missing: string[] = [basename(absolute)];
  let current = dirname(absolute);
  for (;;) {
    try { return join(await realpath(current), ...missing.reverse()); }
    catch (error: unknown) {
      const code = errno(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      missing.push(basename(current));
      current = parent;
    }
  }
}

function newHolderText(): string {
  return JSON.stringify({ pid: process.pid, token: randomBytes(16).toString("hex"), at: Date.now() });
}

function sleep(ms: number): Promise<void> {
  return new Promise(done => setTimeout(done, Math.max(1, ms)));
}

export interface OwnerFileLockLocation {
  lockDir: string;
  lockPath: string;
}

/** Where the lock for `targetPath` lives. Touches no lock file; resolves real paths. */
export async function ownerFileLockLocation(lockRoot: string, targetPath: string): Promise<OwnerFileLockLocation> {
  const lockDir = join(await realpath(resolve(lockRoot)), OWNER_FILE_LOCK_DIR);
  const key = createHash("sha256").update(await canonicalTarget(targetPath)).digest("hex");
  return { lockDir, lockPath: join(lockDir, `${key}${LOCK_SUFFIX}`) };
}

async function ensureLockDir(lockDir: string): Promise<void> {
  await mkdir(lockDir, { recursive: true, mode: 0o700 });
  const info = await lstat(lockDir);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("owner file lock directory is not a directory");
}

/**
 * Removes `lockPath` only if it still holds `expected`, under the lock's
 * guard. "busy" when the guard stays held until `deadline`.
 */
async function removeIfUnchanged(lockPath: string, expected: string, deadline: number): Promise<"removed" | "changed" | "busy"> {
  const guardPath = `${lockPath.slice(0, -LOCK_SUFFIX.length)}${GUARD_SUFFIX}`;
  const mine = newHolderText();
  let delay = 2;
  while (!await createExclusive(guardPath, mine)) {
    const guard = await readSeen(guardPath);
    if (guard !== null && isStale(guard, GUARD_STALE_MS)) {
      // The guard's writer died inside a microsecond section; only another
      // reclaimer of that same dead guard can race this removal.
      const again = await readSeen(guardPath);
      if (again?.text === guard.text) await removeFile(guardPath);
      continue;
    }
    if (guard === null) continue;
    if (Date.now() >= deadline) return "busy";
    await sleep(delay);
    delay = Math.min(delay * 2, 20);
  }
  try {
    const current = await readSeen(lockPath);
    if (current?.text !== expected) return "changed";
    await removeFile(lockPath);
    return "removed";
  } finally {
    const guard = await readSeen(guardPath);
    if (guard?.text === mine) await removeFile(guardPath);
  }
}

const lastSweep = new Map<string, number>();

function sweepSoon(lockRoot: string, staleMs: number): void {
  const now = Date.now();
  const previous = lastSweep.get(lockRoot);
  if (previous !== undefined && now - previous < SWEEP_INTERVAL_MS) return;
  lastSweep.delete(lockRoot);
  lastSweep.set(lockRoot, now);
  while (lastSweep.size > MAX_SWEPT_ROOTS) {
    const oldest = lastSweep.keys().next().value;
    if (oldest === undefined) break;
    lastSweep.delete(oldest);
  }
  void sweepStaleOwnerFileLocks(lockRoot, { staleMs }).catch((error: unknown) => {
    console.warn("[owner-file-lock] stale lock sweep failed", { name: error instanceof Error ? error.name : "UnknownError", errno: errno(error) });
  });
}

/**
 * Runs `operation` while holding the cross-process lock for `targetPath`
 * under `lockRoot` (the owner's home). Throws `OwnerFileLockBusyError`
 * without running it when the lock stays held past the timeout.
 */
export async function withOwnerFileLock<T>(
  lockRoot: string,
  targetPath: string,
  operation: () => Promise<T>,
  options: OwnerFileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? OWNER_FILE_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? OWNER_FILE_LOCK_STALE_MS;
  const deadline = Date.now() + timeoutMs;
  const { lockDir, lockPath } = await ownerFileLockLocation(lockRoot, targetPath);
  await ensureLockDir(lockDir);
  const mine = newHolderText();
  let delay = 5;
  while (!await createExclusive(lockPath, mine)) {
    const seen = await readSeen(lockPath);
    if (seen !== null && isStale(seen, staleMs) && await removeIfUnchanged(lockPath, seen.text, deadline) !== "busy") continue;
    if (Date.now() >= deadline) throw new OwnerFileLockBusyError();
    if (seen === null) continue;
    await sleep(Math.min(delay, deadline - Date.now()));
    delay = Math.min(delay * 2, 50);
  }
  sweepSoon(lockRoot, staleMs);
  try {
    return await operation();
  } finally {
    try {
      if (await removeIfUnchanged(lockPath, mine, Date.now() + timeoutMs) === "busy") {
        console.warn("[owner-file-lock] release left the lock for stale recovery");
      }
    } catch (error: unknown) {
      console.warn("[owner-file-lock] release failed", { name: error instanceof Error ? error.name : "UnknownError", errno: errno(error) });
    }
  }
}

/**
 * Removes stale lock and guard files left by writers that died. Only regular
 * files with a lock name are considered; symlinks are skipped. Returns how
 * many lock files were removed.
 */
export async function sweepStaleOwnerFileLocks(lockRoot: string, options: { staleMs?: number } = {}): Promise<number> {
  const staleMs = options.staleMs ?? OWNER_FILE_LOCK_STALE_MS;
  const lockDir = join(await realpath(resolve(lockRoot)), OWNER_FILE_LOCK_DIR);
  let entries: string[];
  try {
    const info = await lstat(lockDir);
    if (info.isSymbolicLink() || !info.isDirectory()) return 0;
    entries = await readdir(lockDir);
  } catch (error: unknown) {
    if (errno(error) === "ENOENT") return 0;
    throw error;
  }
  let removed = 0;
  for (const entry of entries) {
    const match = LOCK_NAME.exec(entry);
    if (!match) continue;
    const path = join(lockDir, entry);
    let info;
    try { info = await lstat(path); }
    catch (error: unknown) {
      if (errno(error) === "ENOENT") continue;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isFile()) continue;
    const seen = await readSeen(path);
    if (seen === null) continue;
    if (match[1] === "guard") {
      if (isStale(seen, GUARD_STALE_MS) && (await readSeen(path))?.text === seen.text) await removeFile(path);
      continue;
    }
    if (isStale(seen, staleMs) && await removeIfUnchanged(path, seen.text, Date.now() + 1_000) === "removed") removed++;
  }
  return removed;
}
