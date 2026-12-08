import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { writeUtf8FileAtomic } from "../shell/atomic-write.js";
import { GIT_FETCH_MAX_BYTES, MAX_PREBUILT_FILES } from "./git-fetch.js";

/**
 * What an installed view's folder holds and how half-done work is recovered
 * (Codex P0/P1 on view installs). Kept apart from the installer so each piece
 * is small and testable.
 */

/** Written into an installed view's folder: exactly the files the installer put there. */
export const INSTALLED_RECORD = ".matrix-installed.json";
const MAX_INSTALLED_FILES = MAX_PREBUILT_FILES + 1; // Includes the generated manifest.
const MAX_INSTALLED_BYTES = GIT_FETCH_MAX_BYTES + 64 * 1024;
const MAX_RECORD_BYTES = 16 * 1024 * 1024; // Worst-case JSON escaping for bounded path names.
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const InstalledFileSchema = z.strictObject({ path: z.string().min(1).max(512), sha256: Sha256 });
const InstalledRecordSchema = z.strictObject({ version: z.literal(2), digest: Sha256, files: z.array(InstalledFileSchema).max(MAX_INSTALLED_FILES) });

type InstalledFile = z.infer<typeof InstalledFileSchema>;

export async function writeInstalledRecord(dir: string, files: InstalledFile[], digest: string): Promise<void> {
  const record = JSON.stringify({ version: 2, digest, files });
  await writeFile(join(dir, INSTALLED_RECORD), record, { flag: "wx" });
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Hash exactly the regular files installed on disk, including the stamped manifest. */
export async function hashInstalledFiles(dir: string): Promise<InstalledFile[] | null> {
  const files: InstalledFile[] = [];
  const buffer = Buffer.alloc(64 * 1024);
  const stack = [""];
  let total = 0;
  let walked = 0;
  try {
    while (stack.length > 0) {
      const rel = stack.pop()!;
      const parent = join(dir, rel);
      if (!(await lstat(parent)).isDirectory()) return null;
      for await (const entry of await opendir(parent)) {
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        if (++walked > 10_000 || path.length > 512) return null;
        if (path === INSTALLED_RECORD && entry.isFile()) continue;
        if (entry.isDirectory()) {
          stack.push(path);
          continue;
        }
        if (!entry.isFile() || files.length >= MAX_INSTALLED_FILES) return null;
        const handle = await open(join(dir, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const start = await handle.stat();
          if (!start.isFile() || total + start.size > MAX_INSTALLED_BYTES) return null;
          const hash = createHash("sha256");
          let size = 0;
          while (true) {
            const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, start.size - size + 1), null);
            if (bytesRead === 0) break;
            size += bytesRead;
            if (size > start.size) return null;
            hash.update(buffer.subarray(0, bytesRead));
          }
          const end = await handle.stat();
          if (size !== start.size || start.mtimeMs !== end.mtimeMs || start.ctimeMs !== end.ctimeMs) return null;
          total += size;
          files.push({ path, sha256: hash.digest("hex") });
        } finally {
          await handle.close();
        }
      }
    }
  } catch (error: unknown) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
  return files.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
}

export async function readInstalledRecord(dir: string) {
  if (!await realDirectory(dir)) return null;
  const record = await readBoundedJsonFileWithIdentity(join(dir, INSTALLED_RECORD), MAX_RECORD_BYTES);
  const parsed = InstalledRecordSchema.safeParse(record?.value);
  return parsed.success ? parsed.data : null;
}

function sameFiles(actual: InstalledFile[] | null, expected: InstalledFile[]): boolean {
  return actual !== null && actual.length === expected.length && actual.every((file, i) =>
    file.path === expected[i]!.path && file.sha256 === expected[i]!.sha256);
}

/** Unknown contents (including old path-only records) are treated as locally changed. */
export async function hasLocalChanges(dir: string, expected: NonNullable<Awaited<ReturnType<typeof readInstalledRecord>>>): Promise<boolean> {
  const record = await readInstalledRecord(dir);
  return record?.digest !== expected.digest || !sameFiles(record.files, expected.files)
    || !sameFiles(await hashInstalledFiles(dir), expected.files);
}

const PREVIOUS = /^\.([a-z0-9][a-z0-9-]{0,63})\.previous-[0-9a-f-]{36}$/;
const INSTALLING = /^\.([a-z0-9][a-z0-9-]{0,63})\.installing-[0-9a-f-]{36}$/;

async function realDirectory(path: string): Promise<boolean> {
  const stat = await lstat(path).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
  return Boolean(stat && stat.isDirectory() && !stat.isSymbolicLink());
}

/**
 * After a crash: a `.<slug>.previous-*` whose app is missing goes back (the
 * swap stopped between its renames). Once the replacement is visible, move
 * the previous installation into Undo so late edits survive the restart.
 */
export async function recoverAppsDir(appsDir: string, savePrevious: (app: string, path: string) => Promise<void>): Promise<void> {
  let names: string[];
  try { names = await readdir(appsDir); }
  catch (error: unknown) { if (isMissing(error)) return; throw error; }
  for (const name of names) {
    const path = join(appsDir, name);
    const previous = PREVIOUS.exec(name);
    if (previous && await realDirectory(path)) {
      const app = previous[1]!;
      const target = join(appsDir, app);
      const targetStat = await lstat(target).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
      if (targetStat) await savePrevious(app, path);
      else await rename(path, target);
      continue;
    }
    if (INSTALLING.test(name) && await realDirectory(path)) await rm(path, { recursive: true, force: true });
  }
}

/** Clones older than `maxAgeMs` in the installer's own staging folder (left by a crash). */
export async function sweepStaging(
  root: string, now: number, maxAgeMs: number, inUse: (path: string) => boolean,
): Promise<void> {
  if (!await realDirectory(root)) return;
  let directory;
  try { directory = await opendir(root); }
  catch (error: unknown) { if (isMissing(error)) return; throw error; }
  for await (const entry of directory) {
    if (!entry.name.startsWith("matrix-view-src-")) continue;
    const path = join(root, entry.name);
    if (inUse(path)) continue;
    const stat = await lstat(path).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
    if (stat?.isDirectory() && !stat.isSymbolicLink() && stat.mtimeMs + maxAgeMs <= now && !inUse(path)) {
      await rm(path, { recursive: true, force: true });
    }
  }
}

/** A displaced installation, persisted next to the moved folder so it survives a restart. */
const UndoRecordSchema = z.object({
  token: z.string().regex(/^vun_[a-z0-9]{24}$/),
  app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  expiresAt: z.number().int(),
  stagingId: z.uuid().optional(),
  legacyUpdate: z.literal(true).optional(),
  retained: z.literal(true).optional(),
});
export type UndoRecord = z.infer<typeof UndoRecordSchema> & { path: string };

export async function writeUndoRecord(undoRoot: string, record: UndoRecord): Promise<void> {
  if (!await realDirectory(undoRoot)) throw new Error("Missing view undo directory");
  await writeFile(join(undoRoot, `${record.token}.json`), JSON.stringify(UndoRecordSchema.parse(record)), { flag: "wx" });
}

export async function readUndoRecord(undoRoot: string, token: string): Promise<UndoRecord | null> {
  if (!/^vun_[a-z0-9]{24}$/.test(token) || !await realDirectory(undoRoot)) return null;
  const file = await readBoundedJsonFileWithIdentity(join(undoRoot, `${token}.json`), 1024);
  const parsed = UndoRecordSchema.safeParse(file?.value);
  if (!parsed.success || parsed.data.token !== token) return null;
  return { ...parsed.data, path: join(undoRoot, `${token}-${parsed.data.app}`) };
}

/** An old update directory may have received owner writes through an open file descriptor. */
export async function retainEditedUpdateBackup(undoRoot: string, record: UndoRecord): Promise<boolean> {
  if (!record.stagingId && !record.legacyUpdate) return false;
  try {
    if (!await realDirectory(record.path)) return false;
    if (record.retained) return true;
    const installed = await readInstalledRecord(record.path);
    if (installed && !await hasLocalChanges(record.path, installed)) return false;
    // Remember the recovery decision so future previews do not hash retained backups again.
    if (await realDirectory(undoRoot)) {
      const retained = UndoRecordSchema.parse({ ...record, retained: true });
      await writeUtf8FileAtomic(join(undoRoot, `${record.token}.json`), JSON.stringify(retained));
    }
    return true;
  } catch (error: unknown) {
    console.warn("[views] update backup could not be verified", error instanceof Error ? error.name : "UnknownError");
    return true;
  }
}

export async function removeUndo(undoRoot: string, record: Pick<UndoRecord, "token" | "path">): Promise<void> {
  await rm(record.path, { recursive: true, force: true });
  await rm(join(undoRoot, `${record.token}.json`), { force: true });
}

/** Every undo record in the trash, for the sweep. A moved folder without a record is judged by `orphanMaxAgeMs`. */
export async function listUndo(undoRoot: string): Promise<{ records: UndoRecord[]; orphans: string[] }> {
  if (!await realDirectory(undoRoot)) return { records: [], orphans: [] };
  let names: string[];
  try { names = await readdir(undoRoot); }
  catch (error: unknown) { if (isMissing(error)) return { records: [], orphans: [] }; throw error; }
  const records: UndoRecord[] = [];
  const tokens = new Set<string>();
  for (const name of names.filter((n) => /^vun_[a-z0-9]{24}\.json$/.test(n))) {
    const record = await readUndoRecord(undoRoot, name.slice(0, 28));
    if (record) { records.push(record); tokens.add(record.token); }
  }
  const orphans = names.filter((n) => /^vun_[a-z0-9]{24}-[a-z0-9][a-z0-9-]{0,63}$/.test(n) && !tokens.has(n.slice(0, 28))).map((n) => join(undoRoot, n));
  return { records, orphans };
}

/** A surviving staging directory identifies an update that did not publish its new version. */
export async function recoverInterruptedUpdates(appsDir: string, undoRoot: string): Promise<void> {
  const { records } = await listUndo(undoRoot);
  for (const record of records) {
    if (!record.stagingId || !await realDirectory(record.path)) continue;
    if (!await realDirectory(join(appsDir, `.${record.app}.installing-${record.stagingId}`))) continue;
    const target = join(appsDir, record.app);
    const targetStat = await lstat(target).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
    if (targetStat) continue;
    await rename(record.path, target);
    await rm(join(undoRoot, `${record.token}.json`), { force: true });
  }
}

/** One operation at a time per key (an app slug): installs, updates and uninstalls of one app never interleave. */
export function createKeyedLock(maxKeys = 256) {
  const tails = new Map<string, Promise<unknown>>();
  return async function withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    if (!tails.has(key) && tails.size >= maxKeys) throw new Error("Too many concurrent installs");
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(run, run);
    const tail = result.then(() => undefined, () => undefined);
    tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
