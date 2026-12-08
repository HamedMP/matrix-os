import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename as fsRename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { FILE_BATCH_RENAME_MAX, FileNameSchema } from "@matrix-os/contracts";
import { checkedJobPath, FileJobError } from "./archive.js";

/**
 * Batch Rename (F-11) with a journal, so a crash never leaves a folder half
 * renamed: every source first moves to a temporary name (which also makes
 * swaps safe), then each temporary name moves to its target. The journal
 * records the phase and progress; on the next start `recoverBatchRenames`
 * moves everything back to its original name.
 */

const JOURNAL = ["system", "file-jobs", "rename-journal.json"] as const;

const JournalSchema = z.object({
  folder: z.string().max(4096),
  id: z.string().regex(/^[0-9a-f]{12}$/),
  items: z.array(z.object({ from: FileNameSchema, to: FileNameSchema })).max(FILE_BATCH_RENAME_MAX),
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
  rename(from: string, to: string): Promise<void>;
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

/**
 * Undoes an interrupted batch: phase-2 moves back to temporary names, then every
 * temporary name back to its source. Each step is recorded before the next, so
 * running it again after a crash skips what is already done.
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
      if (!(await exists(temp)) && (await exists(join(folder, item.to)))) await fs.rename(join(folder, item.to), temp);
      progress.undone.push(index);
      await writeJournal(journalPath, journal);
    }
  }
  for (const [index, item] of journal.items.entries()) {
    if (progress.restored.includes(index)) continue;
    const temp = join(folder, tempName(journal, index));
    if (await exists(temp)) await fs.rename(temp, join(folder, item.from));
    progress.restored.push(index);
    await writeJournal(journalPath, journal);
  }
}

/** On gateway start: rolls back a batch rename a crash interrupted. True when one was found. */
export async function recoverBatchRenames(homePath: string, fs: BatchRenameFs = { rename: fsRename }): Promise<boolean> {
  const journalPath = join(homePath, ...JOURNAL);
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
  fs: BatchRenameFs = { rename: fsRename },
): Promise<number> {
  const folder = batchFolder(homePath, folderPath);
  const rel = folder.rel;
  const sources = new Set(renames.map((item) => item.from));
  const targets = new Set(renames.map((item) => item.to));
  if (sources.size !== renames.length || targets.size !== renames.length) throw new FileJobError("conflict");
  for (const item of renames) {
    checkedJobPath(homePath, rel ? `${rel}/${item.from}` : item.from, true);
    checkedJobPath(homePath, rel ? `${rel}/${item.to}` : item.to, true);
    if (!(await exists(join(folder.full, item.from)))) throw new FileJobError("not_found");
    // A target may only be taken by a file this batch moves away.
    if (!sources.has(item.to) && (await exists(join(folder.full, item.to)))) throw new FileJobError("conflict");
  }

  const journalPath = join(homePath, ...JOURNAL);
  const journal: Journal = { folder: rel, id: randomBytes(6).toString("hex"), items: renames.map(({ from, to }) => ({ from, to })), phase: 1, done: 0 };
  await mkdir(join(homePath, JOURNAL[0], JOURNAL[1]), { recursive: true });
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
