import { lstat, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";

/**
 * What an installed view's folder holds and how half-done work is recovered
 * (Codex P0/P1 on view installs). Kept apart from the installer so each piece
 * is small and testable.
 */

/** Written into an installed view's folder: exactly the files the installer put there. */
export const INSTALLED_RECORD = ".matrix-installed.json";
const InstalledRecordSchema = z.object({ version: z.literal(1), digest: z.string().max(64), files: z.array(z.string().max(512)).max(5_000) });

export async function writeInstalledRecord(dir: string, files: readonly string[], digest: string): Promise<void> {
  await writeFile(join(dir, INSTALLED_RECORD), JSON.stringify({ version: 1, digest, files: [...files] }), { flag: "wx" });
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * True when the folder holds anything the installer didn't put there (or it
 * has no record): an update or uninstall must not delete the owner's files.
 */
export async function hasLocalChanges(dir: string): Promise<boolean> {
  let record: z.infer<typeof InstalledRecordSchema>;
  try {
    const parsed = InstalledRecordSchema.safeParse(JSON.parse(await readFile(join(dir, INSTALLED_RECORD), "utf8")));
    if (!parsed.success) return true;
    record = parsed.data;
  } catch (error: unknown) {
    if (isMissing(error) || error instanceof SyntaxError) return true;
    throw error;
  }
  const known = new Set([...record.files, "matrix.json", INSTALLED_RECORD]);
  const stack = [""];
  let walked = 0;
  while (stack.length > 0) {
    const rel = stack.pop()!;
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      if (++walked > 10_000) return true;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) stack.push(path);
      else if (!entry.isFile() || !known.has(path)) return true;
    }
  }
  return false;
}

const PREVIOUS = /^\.([a-z0-9][a-z0-9-]{0,63})\.previous-[0-9a-f-]{36}$/;
const INSTALLING = /^\.([a-z0-9][a-z0-9-]{0,63})\.installing-[0-9a-f-]{36}$/;

async function realDirectory(path: string): Promise<boolean> {
  const stat = await lstat(path).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
  return Boolean(stat && stat.isDirectory() && !stat.isSymbolicLink());
}

/**
 * After a crash: a `.<slug>.previous-*` whose app is missing goes back (the
 * swap stopped between its renames); otherwise it, and any staging folder, is
 * removed. Symlinks and other names are left alone.
 */
export async function recoverAppsDir(appsDir: string): Promise<void> {
  let names: string[];
  try { names = await readdir(appsDir); }
  catch (error: unknown) { if (isMissing(error)) return; throw error; }
  for (const name of names) {
    const path = join(appsDir, name);
    const previous = PREVIOUS.exec(name);
    if (previous && await realDirectory(path)) {
      const target = join(appsDir, previous[1]!);
      if (await lstat(target).then(() => true, (error: unknown) => { if (isMissing(error)) return false; throw error; })) await rm(path, { recursive: true, force: true });
      else await rename(path, target);
      continue;
    }
    if (INSTALLING.test(name) && await realDirectory(path)) await rm(path, { recursive: true, force: true });
  }
}

/** Clones older than `maxAgeMs` in the installer's own staging folder (left by a crash). */
export async function sweepStaging(root: string, now: number, maxAgeMs: number): Promise<void> {
  let names: string[];
  try { names = await readdir(root); }
  catch (error: unknown) { if (isMissing(error)) return; throw error; }
  for (const name of names) {
    if (!name.startsWith("matrix-view-src-")) continue;
    const path = join(root, name);
    const stat = await lstat(path).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
    if (stat && stat.isDirectory() && !stat.isSymbolicLink() && stat.mtimeMs + maxAgeMs <= now) await rm(path, { recursive: true, force: true });
  }
}

/** An uninstall that can be undone, persisted next to the moved folder so it survives a restart. */
export interface UndoRecord { token: string; app: string; path: string; expiresAt: number }
const UndoRecordSchema = z.object({ token: z.string().regex(/^vun_[a-z0-9]{24}$/), app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), expiresAt: z.number().int() });

export async function writeUndoRecord(undoRoot: string, record: UndoRecord): Promise<void> {
  await writeFile(join(undoRoot, `${record.token}.json`), JSON.stringify({ token: record.token, app: record.app, expiresAt: record.expiresAt }), { flag: "wx" });
}

export async function readUndoRecord(undoRoot: string, token: string): Promise<UndoRecord | null> {
  if (!/^vun_[a-z0-9]{24}$/.test(token)) return null;
  try {
    const parsed = UndoRecordSchema.safeParse(JSON.parse(await readFile(join(undoRoot, `${token}.json`), "utf8")));
    if (!parsed.success || parsed.data.token !== token) return null;
    return { ...parsed.data, path: join(undoRoot, `${token}-${parsed.data.app}`) };
  } catch (error: unknown) {
    if (isMissing(error) || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function removeUndo(undoRoot: string, record: Pick<UndoRecord, "token" | "path">): Promise<void> {
  await rm(record.path, { recursive: true, force: true });
  await rm(join(undoRoot, `${record.token}.json`), { force: true });
}

/** Every undo record in the trash, for the sweep. A moved folder without a record is judged by `orphanMaxAgeMs`. */
export async function listUndo(undoRoot: string): Promise<{ records: UndoRecord[]; orphans: string[] }> {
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
