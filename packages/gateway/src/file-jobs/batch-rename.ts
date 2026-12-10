import { randomBytes } from "node:crypto";
import { link, lstat, mkdir, readFile, rename as fsRename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { z } from "zod/v4";
import { FILE_BATCH_RENAME_MAX, FileNameSchema } from "@matrix-os/contracts";
import { checkedJobPath, FileJobError, freeName } from "./archive.js";

/**
 * Batch Rename (F-11) with a journal, so a crash never leaves a folder half
 * renamed: every source first moves to a temporary name (which also makes
 * swaps safe), then each temporary name moves to its target. The journal
 * records the phase and progress; on the next start `recoverBatchRenames`
 * moves everything back to its original name.
 *
 * No step replaces an existing file: a terminal or an agent may create a name
 * the batch is about to use at any moment, and that file is theirs.
 */

const JOURNAL = ["system", "file-jobs", "rename-journal.json"] as const;

const JournalSchema = z.object({
  folder: z.string().max(4096),
  id: z.string().regex(/^[0-9a-f]{12}$/),
  items: z.array(z.object({
    from: FileNameSchema,
    to: FileNameSchema,
    /** Which file the batch moved (see `nodeOf`), so a rollback only takes back its own files. Absent in journals written before it was recorded. */
    node: z.string().max(96).optional(),
  })).max(FILE_BATCH_RENAME_MAX),
  phase: z.union([z.literal(1), z.literal(2)]),
  done: z.number().int().min(0),
  /** Rollback progress, so a recovery that is itself interrupted never repeats a step (a swap would swap back). */
  rollback: z.object({
    undone: z.array(z.number().int().min(0)).max(FILE_BATCH_RENAME_MAX),
    restored: z.array(z.number().int().min(0)).max(FILE_BATCH_RENAME_MAX),
  }).optional(),
});
type Journal = z.infer<typeof JournalSchema>;

export interface BatchRenameFs {
  /** Moves `from` to `to`; must fail with `FileJobError("conflict")` instead of replacing an existing `to`. */
  rename(from: string, to: string): Promise<void>;
}

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";

/** Filesystems without hard links answer `link` with one of these. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"]);

async function renameUnlessTaken(from: string, to: string): Promise<void> {
  if (await exists(to)) throw new FileJobError("conflict");
  try {
    await fsRename(from, to);
  } catch (error: unknown) {
    if (["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes(errorCode(error))) throw new FileJobError("conflict");
    throw error;
  }
}

/**
 * A rename that never replaces. Node has no `renameat2(RENAME_NOREPLACE)`, so a
 * file is hard-linked at its new name (which fails if the name is taken) and
 * then unlinked at the old one. Folders cannot be hard-linked: they are checked
 * and then renamed, and the kernel itself refuses to replace a non-empty folder.
 * Anything else (a symlink, which some systems hard-link through to its target)
 * takes the folder path too.
 */
export async function moveWithoutReplacing(from: string, to: string): Promise<void> {
  const source = await lstat(from, { bigint: true });
  if (!source.isFile()) return renameUnlessTaken(from, to);
  try {
    await link(from, to);
  } catch (error: unknown) {
    if (NO_HARD_LINKS.has(errorCode(error))) return renameUnlessTaken(from, to);
    if (errorCode(error) !== "EEXIST") throw error;
    // The same file under both names is this move, stopped by a crash between its two halves: finish it.
    const target = await lstat(to, { bigint: true });
    if (target.dev !== source.dev || target.ino !== source.ino) throw new FileJobError("conflict");
  }
  await unlink(from);
}

const defaultFs: BatchRenameFs = { rename: moveWithoutReplacing };

/**
 * Identifies a file across renames: device, inode and creation time (inode
 * numbers alone are reused once a file is deleted). Null when nothing is there.
 */
async function nodeOf(path: string): Promise<string | null> {
  try {
    const info = await lstat(path, { bigint: true });
    return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

/** The folder a batch works in; the home root itself is allowed (its relative path is empty). */
function batchFolder(homePath: string, folderPath: string): { full: string; rel: string } {
  return folderPath ? checkedJobPath(homePath, folderPath, true) : { full: homePath, rel: "" };
}

const tempName = (journal: Pick<Journal, "id">, index: number) => `.rename-${journal.id}-${index}`;

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Journal updates go through a temporary file and an atomic rename, so a crash mid-write never leaves a torn journal. */
async function writeJournal(journalPath: string, journal: Journal): Promise<void> {
  const temp = `${journalPath}.tmp`;
  await writeFile(temp, JSON.stringify(journal));
  await fsRename(temp, journalPath);
}

const isConflict = (error: unknown) => error instanceof FileJobError && error.code === "conflict";

/**
 * Puts a staged file back at its original name. If something else took that
 * name meanwhile, the original goes beside it as `name (recovered).ext` instead
 * of replacing it or staying hidden under its temporary name.
 */
async function restore(folder: string, temp: string, name: string, fs: BatchRenameFs): Promise<void> {
  try {
    await fs.rename(temp, join(folder, name));
    return;
  } catch (error: unknown) {
    if (!isConflict(error)) throw error;
  }
  const extension = extname(name);
  const stem = `${name.slice(0, name.length - extension.length).slice(0, 200)} (recovered)`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(temp, join(folder, await freeName(folder, stem, extension)));
      console.warn("[file-jobs] A rolled-back file's name was taken; it was restored under a new name");
      return;
    } catch (error: unknown) {
      if (!isConflict(error)) throw error;
    }
  }
  throw new FileJobError("conflict");
}

/**
 * Undoes an interrupted batch: phase-2 moves back to temporary names, then every
 * temporary name back to its source. Each step is recorded before the next, so
 * running it again after a crash skips what is already done. A target is only
 * taken back when it is the file the batch moved there.
 */
async function rollBack(homePath: string, journalPath: string, journal: Journal, fs: BatchRenameFs): Promise<void> {
  const folder = batchFolder(homePath, journal.folder).full;
  const progress = journal.rollback ??= { undone: [], restored: [] };
  await writeJournal(journalPath, journal);
  if (journal.phase === 2) {
    for (let index = Math.min(journal.done, journal.items.length - 1); index >= 0; index -= 1) {
      if (progress.undone.includes(index)) continue;
      const item = journal.items[index]!;
      const temp = join(folder, tempName(journal, index));
      const target = join(folder, item.to);
      const node = await nodeOf(target);
      const ours = node !== null && (item.node ? node === item.node : !(await exists(temp)));
      if (ours) await fs.rename(target, temp);
      progress.undone.push(index);
      await writeJournal(journalPath, journal);
    }
  }
  for (const [index, item] of journal.items.entries()) {
    if (progress.restored.includes(index)) continue;
    const temp = join(folder, tempName(journal, index));
    if (await exists(temp)) await restore(folder, temp, item.from, fs);
    progress.restored.push(index);
    await writeJournal(journalPath, journal);
  }
}

/** On gateway start: rolls back a batch rename a crash interrupted. True when one was found. */
/**
 * Where a batch rename's journal lives: Files' state, so always under `stateHome` (MATRIX_HOME). For the Matrix home
 * itself the path is unchanged; an account home (D9) has its own journal, so recovery rolls back the right folder.
 */
export function renameJournalPath(homePath: string, stateHome: string = homePath): string {
  if (resolve(stateHome) === resolve(homePath)) return join(homePath, ...JOURNAL);
  return join(stateHome, JOURNAL[0], JOURNAL[1], "rename-journal-account-home.json");
}

export async function recoverBatchRenames(homePath: string, fs: BatchRenameFs = defaultFs, stateHome: string = homePath): Promise<boolean> {
  const journalPath = renameJournalPath(homePath, stateHome);
  let raw: string;
  try {
    raw = await readFile(journalPath, "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    parsed = null;
  }
  const journal = JournalSchema.safeParse(parsed);
  if (journal.success) await rollBack(homePath, journalPath, journal.data, fs);
  // Only the first, exclusive write can be torn, and nothing is renamed before it completes.
  else console.warn("[file-jobs] Unreadable rename journal removed");
  await rm(journalPath, { force: true });
  await rm(`${journalPath}.tmp`, { force: true });
  return true;
}

export async function batchRename(
  homePath: string,
  folderPath: string,
  renames: ReadonlyArray<{ from: string; to: string }>,
  fs: BatchRenameFs = defaultFs,
  stateHome: string = homePath,
): Promise<number> {
  const folder = batchFolder(homePath, folderPath);
  const rel = folder.rel;
  const sources = new Set(renames.map((item) => item.from));
  const targets = new Set(renames.map((item) => item.to));
  if (sources.size !== renames.length || targets.size !== renames.length) throw new FileJobError("conflict");
  const items: Journal["items"] = [];
  for (const item of renames) {
    checkedJobPath(homePath, rel ? `${rel}/${item.from}` : item.from, true);
    checkedJobPath(homePath, rel ? `${rel}/${item.to}` : item.to, true);
    const node = await nodeOf(join(folder.full, item.from));
    if (node === null) throw new FileJobError("not_found");
    // A target may only be taken by a file this batch moves away. The moves below check again, without replacing.
    if (!sources.has(item.to) && (await exists(join(folder.full, item.to)))) throw new FileJobError("conflict");
    items.push({ from: item.from, to: item.to, node });
  }

  const journalPath = renameJournalPath(homePath, stateHome);
  const journal: Journal = { folder: rel, id: randomBytes(6).toString("hex"), items, phase: 1, done: 0 };
  await mkdir(dirname(journalPath), { recursive: true });
  try {
    await writeFile(journalPath, JSON.stringify(journal), { flag: "wx" });
  } catch (error: unknown) {
    // Another batch is running (or waiting for recovery).
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileJobError("busy");
    throw error;
  }
  const record = () => writeJournal(journalPath, journal);
  try {
    for (const [index, item] of journal.items.entries()) {
      await fs.rename(join(folder.full, item.from), join(folder.full, tempName(journal, index)));
      journal.done = index + 1;
      await record();
    }
    journal.phase = 2;
    journal.done = 0;
    await record();
    for (const [index, item] of journal.items.entries()) {
      await fs.rename(join(folder.full, tempName(journal, index)), join(folder.full, item.to));
      journal.done = index + 1;
      await record();
    }
  } catch (error: unknown) {
    console.warn("[file-jobs] Batch rename failed; rolling back:", error instanceof Error ? error.name : "UnknownError");
    await rollBack(homePath, journalPath, journal, fs);
    await rm(journalPath, { force: true });
    throw error instanceof FileJobError ? error : new FileJobError("unavailable");
  }
  await rm(journalPath, { force: true });
  return journal.items.length;
}
