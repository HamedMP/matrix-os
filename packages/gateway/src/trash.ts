import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, rename, rm, unlink } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { restoreWithoutReplacing } from "./trash-restore.js";
import { withOwnerFileMutation, withOwnerFilePublishLock, type OwnerFileLockHandle } from "./owner-file-mutations.js";
import {
  isDeniedFileApiMutationPath,
  isProtectedHomeSubpath,
  resolveWithinHome,
  resolveWritableFileApiPath,
} from "./path-security.js";

const MANIFEST_NAME = ".manifest.json";
const STAGING_NAME = ".manifest.json.tmp";
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_MANIFEST_ENTRIES = 10_000;

function isStoredTrashPath(path: string): boolean {
  if (!path.startsWith(".trash/")) return false;
  const name = path.slice(".trash/".length);
  return name !== "" && ![".", "..", MANIFEST_NAME, STAGING_NAME].includes(name)
    && !name.includes("/") && !name.includes("\0")
    && (process.platform !== "win32" || !name.includes("\\"));
}

const TrashManifestSchema = z.array(z.object({
  entryId: z.uuid().optional(),
  name: z.string().min(1).max(4096),
  originalPath: z.string().min(1).max(4096),
  deletedAt: z.string().min(1).max(128),
  trashPath: z.string().max(4096).refine(isStoredTrashPath),
})).max(MAX_MANIFEST_ENTRIES);
type TrashManifestEntry = z.infer<typeof TrashManifestSchema>[number];

interface TrashListEntry extends TrashManifestEntry {
  size?: number;
  type: "file" | "directory";
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function statIfPresent(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function readManifest(trashDir: string): Promise<TrashManifestEntry[]> {
  const directory = await statIfPresent(trashDir);
  if (!directory) return [];
  if (!directory.isDirectory()) throw new Error("Trash directory unavailable");
  let file;
  try {
    file = await open(join(trashDir, MANIFEST_NAME), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) throw new Error("Trash index unavailable");
    const contents = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < contents.length) {
      const { bytesRead } = await file.read(contents, count, contents.length - count, count);
      if (bytesRead === 0) break;
      count += bytesRead;
    }
    if (count !== info.size) throw new Error("Trash index changed");
    return TrashManifestSchema.parse(JSON.parse(contents.toString("utf8", 0, count)));
  } finally {
    await file.close();
  }
}

async function writeManifest(trashDir: string, manifest: TrashManifestEntry[]): Promise<void> {
  const data = JSON.stringify(manifest, null, 2);
  if (manifest.length > MAX_MANIFEST_ENTRIES || Buffer.byteLength(data) > MAX_MANIFEST_BYTES) {
    throw new Error("Trash index is full");
  }
  const tmpPath = join(trashDir, STAGING_NAME);
  const stale = await statIfPresent(tmpPath);
  if (stale) {
    // A process exit may leave the single reserved staging file behind.
    if (!stale.isFile()) throw new Error("Trash staging unavailable");
    await unlink(tmpPath);
  }
  const staging = await open(tmpPath, "wx", 0o600);
  try {
    await staging.writeFile(data, "utf8");
    await staging.sync();
  } finally {
    await staging.close();
  }
  await rename(tmpPath, join(trashDir, MANIFEST_NAME));
}

const LEGACY_RESTORE_PROTECTED_PATHS = ["system/config.json", "system/matrix.db", "system/soul.md", "agents"];

function unavailable(operation: string, error: unknown) {
  console.warn(`[trash] ${operation} failed:`, error instanceof Error ? error.name : "UnknownError");
  return { ok: false as const, error: "Trash is unavailable", status: 503 };
}

/** The bytes a conditional trash expects the file to hold: the revision its caller copied. */
export interface ExpectedFileRevision { size: number; sha256: string }
/** Same cap as a relay copy (`RELAY_MAX_FILE_BYTES`): nothing larger was ever copied whole. */
export const CONDITIONAL_TRASH_MAX_BYTES = 10 * 1024 * 1024;
const SOURCE_CHANGED = { ok: false as const, error: "Source changed", status: 409 };

/**
 * Hashes a regular file through one handle. Returns its identity as read, or
 * null when it is not the expected revision or changed while being read.
 */
async function readExpectedRevision(path: string, expected: ExpectedFileRevision): Promise<Stats | null> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isMissing(error) || (error instanceof Error && "code" in error && error.code === "ELOOP")) return null;
    throw error;
  }
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size !== expected.size || before.size > CONDITIONAL_TRASH_MAX_BYTES) return null;
    const hash = createHash("sha256");
    const chunk = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > expected.size) return null;
      hash.update(chunk.subarray(0, bytesRead));
    }
    const after = await file.stat();
    if (total !== expected.size || hash.digest("hex") !== expected.sha256 || !sameRevision(before, after)) return null;
    return after;
  } finally {
    await file.close();
  }
}

function sameRevision(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

/**
 * Moves a file or folder to Trash. With `expect` (a relay move's removal step)
 * it trashes only a regular file whose bytes are that revision, and answers 409
 * otherwise. The bytes are hashed inside this home's mutation queue, so no File
 * API write can land between the comparison and the rename; the rename itself
 * runs under the file's cross-process publish lock after re-checking that the
 * inode, size and change time are still the ones hashed, so a sync-daemon or app
 * write is seen too. A process that writes the file without that lock in the
 * instant between the re-check and the rename is the remaining window.
 */
const TRASH_OTHER_DRIVE = { ok: false, error: "This can't go to Trash because it's on another drive.", status: 409, code: "trash_other_drive" } as const;

export async function fileDelete(
  homePath: string,
  requestedPath: string,
  options?: { withUndo: boolean; expect?: ExpectedFileRevision; trashHome?: string },
): Promise<{ ok: boolean; trashPath?: string; entryId?: string; error?: string; status?: number; code?: string }> {
  const lexicalPath = resolveWithinHome(homePath, requestedPath);
  if (!lexicalPath) return { ok: false, error: "Invalid path" };
  if (isProtectedHomeSubpath(homePath, lexicalPath)) {
    return { ok: false, error: "Protected path cannot be deleted", status: 403 };
  }
  if (isDeniedFileApiMutationPath(homePath, requestedPath)) return { ok: false, error: "Invalid path" };

  const trashHome = options?.trashHome ?? homePath;
  const trashDir = join(trashHome, ".trash");
  try {
    return await withOwnerFileMutation(trashDir, async () => {
      const resolved = resolveWritableFileApiPath(homePath, requestedPath);
      if (!resolved) return { ok: false, error: "Invalid path" };
      const info = await statIfPresent(resolved);
      if (!info) return { ok: false, error: "Not found", status: 404 };
      if (!info.isFile() && !info.isDirectory()) return { ok: false, error: "Invalid path" };
      const expected = options?.expect;
      const hashed = expected ? await readExpectedRevision(resolved, expected) : null;
      if (expected && (!hashed || hashed.ino !== info.ino || hashed.dev !== info.dev)) return SOURCE_CHANGED;
      await mkdir(trashDir, { recursive: true, mode: 0o700 });

      const name = basename(resolved);
      const entries = await trashList(homePath, trashHome);
      const manifest = entries.entries.map(({ type: _type, size: _size, ...entry }) => entry);
      // Never reuse restore tokens, even if the same source is moved again.
      const trashPath = `.trash/${randomUUID()}`;
      const entryId = options?.withUndo ? randomUUID() : undefined;
      const entry = {
        ...(entryId ? { entryId } : {}),
        name, originalPath: relative(homePath, resolved), deletedAt: new Date().toISOString(), trashPath,
      };
      // Recovery is recorded first. A stopped operation with no destination
      // file leaves an invisible reservation that the next mutation drops.
      await writeManifest(trashDir, [...manifest, entry]);
      // D46: every move publishes under the source's cross-process lock, so sync
      // cannot replace the file between this final check and the rename.
      const publish = async (lock: OwnerFileLockHandle) => {
        const liveSource = await statIfPresent(resolved);
        if (liveSource?.ino !== info.ino || liveSource.dev !== info.dev
          || resolveWritableFileApiPath(homePath, requestedPath) !== resolved
          || (hashed && !sameRevision(hashed, liveSource))) {
          return SOURCE_CHANGED;
        }
        await lock.assertHeld();
        try {
          await rename(resolved, join(trashHome, trashPath));
        } catch (error: unknown) {
          // D9: an account-home Trash lives in MATRIX_HOME; an item on another drive can't be moved there. Nothing
          // moved, and the unused reservation is dropped by the next mutation.
          if ((error as NodeJS.ErrnoException).code === "EXDEV") return TRASH_OTHER_DRIVE;
          throw error;
        }
        return { ok: true, trashPath, ...(entryId ? { entryId } : {}) };
      };
      return await withOwnerFilePublishLock(homePath, resolved, publish);
    });
  } catch (error) {
    return unavailable("Move to Trash", error);
  }
}

/**
 * D9: `trashHome` is where `.trash` lives. It is the Files root itself, except for an account-home root, whose Trash
 * is kept in MATRIX_HOME (system/files-trash/account-home) so nothing is written into the user's home.
 */
export async function trashList(homePath: string, trashHome: string = homePath): Promise<{ entries: TrashListEntry[] }> {
  const manifest = await readManifest(join(trashHome, ".trash"));
  const entries: TrashListEntry[] = [];
  for (const entry of manifest) {
    const stats = await statIfPresent(join(trashHome, entry.trashPath));
    if (stats?.isDirectory()) entries.push({ ...entry, type: "directory" });
    if (stats?.isFile()) entries.push({ ...entry, size: stats.size, type: "file" });
  }
  return { entries };
}

/**
 * The Trash index last read by trashOriginalPath, kept while the index file is the same file
 * (writes replace it by rename, so its identity changes with every change). One slot, bounded by
 * the index's own caps: a gateway serves one home.
 */
let lastIndex: { path: string; identity: string; origins: ReadonlyMap<string, string> } | null = null;

/**
 * Where the Trash entry `trashPath` (".trash/<name>") came from, or null when the index has no
 * such entry. A lookup of one entry: unlike trashList it stats nothing in Trash, and it parses the
 * index only when the index changed since the last lookup. It rejects when the index cannot be read.
 */
export async function trashOriginalPath(homePath: string, trashPath: string): Promise<string | null> {
  if (!isStoredTrashPath(trashPath)) return null;
  const trashDir = join(homePath, ".trash");
  const path = join(trashDir, MANIFEST_NAME);
  const info = await statIfPresent(path);
  if (!info) return null;
  const identity = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`;
  if (lastIndex?.path !== path || lastIndex.identity !== identity) {
    const manifest = await readManifest(trashDir);
    lastIndex = { path, identity, origins: new Map(manifest.map(entry => [entry.trashPath, entry.originalPath])) };
  }
  return lastIndex.origins.get(trashPath) ?? null;
}

export async function trashRestore(
  homePath: string,
  trashPath: string,
  expectedEntryId?: string,
  trashHome: string = homePath,
): Promise<{ ok: boolean; restoredTo?: string; error?: string; status?: number }> {
  const normalized = trashPath.replace(/^\/+/, "");
  if (!isStoredTrashPath(normalized)) return { ok: false, error: "Invalid trash path" };
  const trashDir = join(trashHome, ".trash");

  try {
    return await withOwnerFileMutation(trashDir, async () => {
      const manifest = await readManifest(trashDir);
      const entry = manifest.find((item) => item.trashPath === normalized);
      const source = join(trashHome, normalized);
      const sourceInfo = entry && await statIfPresent(source);
      if (!entry || (!sourceInfo?.isFile() && !sourceInfo?.isDirectory())) {
        return { ok: false, error: "Not found in trash", status: 404 };
      }

      if (expectedEntryId !== undefined && entry.entryId !== expectedEntryId) {
        return { ok: false, error: "Trash entry changed", status: 409 };
      }

      const lexicalPath = resolveWithinHome(homePath, entry.originalPath);
      const originalPath = lexicalPath && relative(homePath, lexicalPath);
      if (!originalPath || isDeniedFileApiMutationPath(homePath, entry.originalPath) || originalPath.startsWith(".trash/")
        || originalPath === ".trash" || LEGACY_RESTORE_PROTECTED_PATHS.some((path) => originalPath === path || originalPath.startsWith(`${path}/`))) {
        return { ok: false, error: "Cannot restore to a protected path", status: 403 };
      }
      const restorePath = resolveWritableFileApiPath(homePath, entry.originalPath);
      if (!restorePath) {
        // A regular or dangling link in the destination slot is a conflict.
        if ((await statIfPresent(lexicalPath))?.isSymbolicLink()) {
          return { ok: false, error: "Destination already exists", status: 409 };
        }
        return { ok: false, error: "Invalid restore path" };
      }
      // D46: the final check and the no-replace move run under the destination's
      // cross-process lock, so they serialize with sync. A conflict, a busy lock
      // or a lost lock leaves the manifest, and with it the Undo entry, unchanged.
      const moved = await withOwnerFilePublishLock(homePath, restorePath, async (lock) => {
        if (await statIfPresent(restorePath)) return false;
        await lock.assertHeld();
        return restoreWithoutReplacing(resolve(homePath), basename(source), originalPath, trashHome === homePath ? undefined : resolve(trashDir));
      });
      if (!moved) return { ok: false, error: "Destination already exists", status: 409 };
      try {
        await writeManifest(trashDir, manifest.filter((item) => item.trashPath !== normalized));
      } catch (error) {
        // The file was restored. A stale row without a file is invisible.
        unavailable("Restore index cleanup", error);
      }
      return { ok: true, restoredTo: entry.originalPath };
    });
  } catch (error) {
    return unavailable("Restore", error);
  }
}

export async function trashEmpty(homePath: string, trashHome: string = homePath): Promise<{ ok: boolean; deleted: number }> {
  const trashDir = join(trashHome, ".trash");
  return withOwnerFileMutation(trashDir, async () => {
    const manifest = await readManifest(trashDir);
    if (manifest.length === 0) return { ok: true, deleted: 0 };
    let deleted = 0;
    const remaining: TrashManifestEntry[] = [];
    for (const entry of manifest) {
      try {
        const file = join(trashHome, entry.trashPath);
        if (!await statIfPresent(file)) continue;
        await rm(file, { recursive: true, force: true });
        deleted++;
      } catch (error) {
        unavailable("Empty Trash", error);
        remaining.push(entry);
      }
    }
    await writeManifest(trashDir, remaining);
    return { ok: remaining.length === 0, deleted };
  });
}
