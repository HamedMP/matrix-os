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
 * - A lock is stale when its pid is dead. A holder whose process is alive on
 *   this machine is never reclaimed, however long it takes: reclaiming it
 *   would let a second writer publish while the first can still publish
 *   over it. Only a lock whose holder cannot be read (malformed, or a pid
 *   that cannot be checked) falls back to expiring after `staleMs`.
 * - Every holder confirms it still owns the lock (its token is still in the
 *   lock file) right before it publishes, with the handle `withOwnerFileLock`
 *   passes to the operation. A holder that lost it does not publish.
 *   Removing a lock file, to reclaim a stale one or to release one's own,
 *   happens only under that lock's `.guard` file, also created exclusively,
 *   after re-reading that the content is still the one judged. While the
 *   guard is held nobody else can remove the lock file and nobody can create
 *   one (it still exists), so a fresh lock is never removed by mistake.
 * - Waiting is bounded: past `timeoutMs` the caller gets
 *   `OwnerFileLockBusyError` and must not write unlocked. A waiter times out
 *   rather than take a live holder's lock.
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

/**
 * The holder no longer owns its lock: another writer reclaimed it. It must
 * not publish. A busy error, so callers answer it as retryable.
 */
export class OwnerFileLockLostError extends OwnerFileLockBusyError {
  constructor() {
    super();
    this.message = "Owner file lock was lost before publishing";
    this.name = "OwnerFileLockLostError";
  }
}

export interface OwnerFileLockOptions {
  /** Longest wait for the lock before `OwnerFileLockBusyError`. */
  timeoutMs?: number;
  /** Age after which a lock whose holder cannot be read or checked is reclaimed. A live holder never expires. */
  staleMs?: number;
}

/** Passed to the operation run under the lock. */
export interface OwnerFileLockHandle {
  /** True while this holder's token is still in the lock file. */
  stillHeld(): Promise<boolean>;
  /** Throws `OwnerFileLockLostError` unless still held. Call right before the rename, link or unlink that publishes. */
  assertHeld(): Promise<void>;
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

/** "unknown" when the pid cannot be checked. */
function liveness(pid: number): "alive" | "dead" | "unknown" {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error: unknown) {
    const code = errno(error);
    if (code === "ESRCH") return "dead";
    // EPERM: the process exists but belongs to another user.
    return code === "EPERM" ? "alive" : "unknown";
  }
}

/**
 * Tokens of the locks this process holds right now. A lock with this process's
 * pid but a token not in this set was left behind by a release that failed,
 * so this process can reclaim it even though its pid is alive.
 */
const ACTIVE_TOKENS = new Set<string>();
/** Failed releases retried in the background, so other processes are not blocked until this one exits. */
const RELEASE_RETRY_DELAYS_MS = [250, 1_000, 5_000, 30_000];

/** A live holder is never stale; the age only decides for a holder that cannot be read or checked. */
function isLockStale(seen: Seen, staleMs: number): boolean {
  if (seen.holder !== null && seen.holder.pid === process.pid && !ACTIVE_TOKENS.has(seen.holder.token)) return true;
  const state = seen.holder === null ? "unknown" : liveness(seen.holder.pid);
  if (state !== "unknown") return state === "dead";
  return Date.now() - seen.mtimeMs > staleMs;
}

/** A guard section lasts microseconds, so an old guard is reclaimed even from a live (hung) writer. */
function isGuardStale(seen: Seen): boolean {
  return (seen.holder !== null && liveness(seen.holder.pid) === "dead") || Date.now() - seen.mtimeMs > GUARD_STALE_MS;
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
    if (guard !== null && isGuardStale(guard)) {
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
 * without running it when the lock stays held past the timeout. The
 * operation calls `lock.assertHeld()` immediately before it publishes.
 */
export async function withOwnerFileLock<T>(
  lockRoot: string,
  targetPath: string,
  operation: (lock: OwnerFileLockHandle) => Promise<T>,
  options: OwnerFileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? OWNER_FILE_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? OWNER_FILE_LOCK_STALE_MS;
  const deadline = Date.now() + timeoutMs;
  const { lockDir, lockPath } = await ownerFileLockLocation(lockRoot, targetPath);
  await ensureLockDir(lockDir);
  const mine = newHolderText();
  // Registered before the lock file can exist, so neither this process nor its sweep ever
  // sees a lock it is taking as abandoned; removed on every way out below.
  const token = (JSON.parse(mine) as Holder).token;
  ACTIVE_TOKENS.add(token);
  let delay = 5;
  try {
    while (!await createExclusive(lockPath, mine)) {
      const seen = await readSeen(lockPath);
      if (seen !== null && isLockStale(seen, staleMs) && await removeIfUnchanged(lockPath, seen.text, deadline) !== "busy") continue;
      if (Date.now() >= deadline) throw new OwnerFileLockBusyError();
      if (seen === null) continue;
      await sleep(Math.min(delay, deadline - Date.now()));
      delay = Math.min(delay * 2, 50);
    }
  } catch (error: unknown) {
    ACTIVE_TOKENS.delete(token);
    throw error;
  }
  sweepSoon(lockRoot, staleMs);
  const stillHeld = async () => (await readSeen(lockPath))?.text === mine;
  const handle: OwnerFileLockHandle = {
    stillHeld,
    assertHeld: async () => {
      if (!await stillHeld()) throw new OwnerFileLockLostError();
    },
  };
  try {
    return await operation(handle);
  } finally {
    const released = await releaseOnce(lockPath, mine, timeoutMs);
    // Inactive only after the release attempt, so the background sweep never races this
    // release; if it failed, this process may reclaim the lock from now on.
    ACTIVE_TOKENS.delete(token);
    if (!released) retryRelease(lockPath, mine, timeoutMs, 0);
  }
}

/** True when the lock is gone or no longer this holder's. */
async function releaseOnce(lockPath: string, mine: string, timeoutMs: number): Promise<boolean> {
  try {
    return await removeIfUnchanged(lockPath, mine, Date.now() + timeoutMs) !== "busy";
  } catch (error: unknown) {
    console.warn("[owner-file-lock] release failed", { name: error instanceof Error ? error.name : "UnknownError", errno: errno(error) });
    return false;
  }
}

/** Retries a failed release a few times in the background; the timer never keeps the process alive. */
function retryRelease(lockPath: string, mine: string, timeoutMs: number, attempt: number): void {
  const delay = RELEASE_RETRY_DELAYS_MS[attempt];
  if (delay === undefined) {
    console.warn("[owner-file-lock] release gave up; the lock is reclaimed when this process next needs it or exits");
    return;
  }
  const timer = setTimeout(() => {
    void releaseOnce(lockPath, mine, timeoutMs).then((done) => {
      if (!done) retryRelease(lockPath, mine, timeoutMs, attempt + 1);
    });
  }, delay);
  timer.unref?.();
}

/**
 * Removes stale lock and guard files left by writers that died; a live
 * holder's lock is kept however old it is. Only regular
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
      if (isGuardStale(seen) && (await readSeen(path))?.text === seen.text) await removeFile(path);
      continue;
    }
    if (isLockStale(seen, staleMs) && await removeIfUnchanged(path, seen.text, Date.now() + 1_000) === "removed") removed++;
  }
  return removed;
}
