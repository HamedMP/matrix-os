/**
 * Replacing or deleting a synced file only while it is still the copy the
 * sync decision was made from.
 *
 * Other processes write the same files: on a Matrix computer the gateway
 * saves app and office documents into the owner's home. Both sides take the
 * shared owner file lock around "check the file, then replace it", so a save
 * that lands after this daemon looked at the file is seen here and goes down
 * the conflict path instead of being overwritten.
 */
import { lstat, rename, stat, unlink } from "node:fs/promises";
import { relative, resolve, isAbsolute } from "node:path";
import { withOwnerFileLock } from "@matrix-os/contracts/owner-file-lock";
import { hashFile } from "../lib/hash.js";

/** The daemon is a background writer, so it waits longer for an interactive save than a save waits for it. */
export const SYNC_FILE_LOCK_TIMEOUT_MS = 15_000;
/** A file that changes under every attempt is retried on the next sync pass. */
export const MAX_LOCAL_REPLACE_ATTEMPTS = 3;

export interface LocalObservation {
  hash: string;
  size: number;
  mtimeMs: number;
  /** Device, inode, size and nanosecond times of the path itself, taken before hashing. */
  identity: string;
}

function isENOENT(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT";
}

async function identityOf(path: string): Promise<string | null> {
  try {
    const info = await lstat(path, { bigint: true });
    if (info.isSymbolicLink()) return "symlink";
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  } catch (err: unknown) {
    if (isENOENT(err)) return null;
    throw err;
  }
}

/**
 * The local file's hash plus the identity it had before hashing, or null when
 * it is missing. A file changed while hashing no longer matches the identity,
 * so a later replace treats it as changed.
 */
export async function observeLocalFile(path: string): Promise<LocalObservation | null> {
  const identity = await identityOf(path);
  if (identity === null) return null;
  try {
    const [hash, info] = await Promise.all([hashFile(path), stat(path)]);
    return { hash, size: info.size, mtimeMs: info.mtimeMs, identity };
  } catch (err: unknown) {
    if (isENOENT(err)) return null;
    throw err;
  }
}

/**
 * The directory whose owner file lock this daemon shares with the gateway:
 * the Matrix home when the sync root is inside it, else the sync root.
 */
export function ownerFileLockRoot(syncRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const home = env.MATRIX_HOME;
  if (home && isAbsolute(home)) {
    const rel = relative(resolve(home), resolve(syncRoot));
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return resolve(home);
  }
  return resolve(syncRoot);
}

async function assertNotSymlink(path: string): Promise<string | null> {
  const identity = await identityOf(path);
  if (identity === "symlink") throw new Error("refusing to overwrite symlink");
  return identity;
}

/**
 * Moves `stagedPath` over `localPath` if the local file is still `expected`
 * (null: still missing). Returns false, leaving the staged file in place,
 * when it changed. Throws `OwnerFileLockBusyError` (retry on the next pass)
 * when the lock stays busy or another writer took it over before the rename.
 */
export function replaceIfUnchanged(
  lockRoot: string,
  localPath: string,
  stagedPath: string,
  expected: LocalObservation | null,
): Promise<boolean> {
  return withOwnerFileLock(lockRoot, localPath, async lock => {
    if (await assertNotSymlink(localPath) !== (expected?.identity ?? null)) return false;
    // A writer that took the lock over may have saved since the check above.
    await lock.assertHeld();
    await rename(stagedPath, localPath);
    return true;
  }, { timeoutMs: SYNC_FILE_LOCK_TIMEOUT_MS });
}

/** Deletes `localPath` if it is still `expected`. Returns false when it changed. */
export function unlinkIfUnchanged(lockRoot: string, localPath: string, expected: LocalObservation): Promise<boolean> {
  return withOwnerFileLock(lockRoot, localPath, async lock => {
    const identity = await identityOf(localPath);
    if (identity === null) return true;
    if (identity !== expected.identity) return false;
    await lock.assertHeld();
    try { await unlink(localPath); }
    catch (err: unknown) {
      if (!isENOENT(err)) throw err;
    }
    return true;
  }, { timeoutMs: SYNC_FILE_LOCK_TIMEOUT_MS });
}
