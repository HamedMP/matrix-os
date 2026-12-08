import { randomBytes } from "node:crypto";
import { link, lstat, mkdir, readFile, rename as fsRename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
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
  /**
   * The empty folder the move in flight made to hold a name (a temporary name or
   * a target), and which folder that was. A crash between making it and moving
   * the real folder onto it leaves it behind; recovery removes exactly that one.
   */
  reserved: z.object({ name: z.string().min(1).max(300).refine((name) => !name.includes("/") && name !== "." && name !== ".."), node: z.string().max(96) }).optional(),
});
type Journal = z.infer<typeof JournalSchema>;

/** Told the identity of an empty folder a move created to hold its target name, before the move relies on it. */
export type ReservationRecorder = (node: string) => Promise<void>;

export interface BatchRenameFs {
  /**
   * Moves `from` to `to`; must fail with `FileJobError("conflict")` instead of replacing an existing `to`.
   * A move that first holds `to` with a placeholder reports it through `reserved`, so a crash can be cleaned up.
   */
  rename(from: string, to: string, reserved?: ReservationRecorder): Promise<void>;
}

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";

/** Filesystems without hard links (or that refuse this one) answer `link` with one of these. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"]);

/**
 * Moves a folder to a name nothing holds. Folders cannot be hard-linked, so the
 * name is taken first with an exclusive `mkdir` (it fails if anything is there,
 * and from then on anyone else's create at that name fails). `rename(2)` then
 * swaps the folder in over that empty reservation in one step; the kernel
 * refuses if the reservation has since received an entry, and then nothing moves.
 *
 * What this proves: the move never replaces a file, a symlink, a folder with
 * anything in it, or any folder that existed before the reservation. What is
 * left: a process that removes the reservation and creates its own empty folder
 * at the name between the identity check and the rename has that empty folder
 * replaced. Node has no `renameat2(RENAME_NOREPLACE)` to close that.
 */
async function moveFolderWithoutReplacing(from: string, to: string, reserved?: ReservationRecorder): Promise<void> {
  try {
    await mkdir(to);
  } catch (error: unknown) {
    if (errorCode(error) === "EEXIST") throw new FileJobError("conflict");
    throw error;
  }
  const reservation = await nodeOf(to);
  try {
    if (reservation === null) throw new FileJobError("conflict");
    await reserved?.(reservation);
    if ((await nodeOf(to)) !== reservation) throw new FileJobError("conflict");
    await fsRename(from, to);
  } catch (error: unknown) {
    await dropReservation(to, reservation);
    if (["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes(errorCode(error))) throw new FileJobError("conflict");
    throw error;
  }
}

/** Removes a reservation that is still the empty folder the move made; `rmdir` leaves anything else alone. */
async function dropReservation(path: string, reservation: string | null): Promise<void> {
  try {
    if (reservation !== null && (await nodeOf(path)) === reservation) await rmdir(path);
  } catch (error: unknown) {
    // Someone put an entry into it meanwhile: the folder is theirs now and stays.
    if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(errorCode(error))) throw error;
  }
}

/**
 * A rename that never replaces. Node has no `renameat2(RENAME_NOREPLACE)`, so a
 * file or symlink is hard-linked at its new name (which fails if the name is
 * taken) and then unlinked at the old one. A folder goes through a reserved name
 * (`moveFolderWithoutReplacing`). Where neither guarantee holds the move is
 * refused with `unavailable`: a filesystem without hard links, or a system whose
 * `link` follows a symlink to its target. There is no check-then-rename path.
 */
export async function moveWithoutReplacing(from: string, to: string, reserved?: ReservationRecorder): Promise<void> {
  const source = await lstat(from, { bigint: true });
  if (source.isDirectory()) return moveFolderWithoutReplacing(from, to, reserved);
  try {
    await link(from, to);
  } catch (error: unknown) {
    if (NO_HARD_LINKS.has(errorCode(error))) throw new FileJobError("unavailable");
    if (errorCode(error) !== "EEXIST") throw error;
    // The same file under both names is this move, stopped by a crash between its two halves: finish it.
    const target = await lstat(to, { bigint: true });
    if (target.dev !== source.dev || target.ino !== source.ino) throw new FileJobError("conflict");
  }
  const linked = await lstat(to, { bigint: true });
  if (linked.dev !== source.dev || linked.ino !== source.ino) {
    // `link` followed a symlink: the new name is a second name for its target, not the symlink. Take it back and refuse.
    let followed = null;
    try {
      if (source.isSymbolicLink()) followed = await stat(from, { bigint: true });
    } catch (error: unknown) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    if (followed && followed.dev === linked.dev && followed.ino === linked.ino) await unlink(to);
    throw new FileJobError("unavailable");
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

/** Moves one entry of the batch's folder to another name in it (both are plain names). */
type JournaledMove = (fromName: string, toName: string) => Promise<void>;

/** A folder's name reservation reaches the journal before the move relies on it, so recovery can remove it. */
function journaledMove(folder: string, journalPath: string, journal: Journal, fs: BatchRenameFs): JournaledMove {
  return async (fromName, toName) => {
    await fs.rename(join(folder, fromName), join(folder, toName), async (node) => {
      journal.reserved = { name: toName, node };
      await writeJournal(journalPath, journal);
    });
    delete journal.reserved;
  };
}

/**
 * Puts a staged file back at its original name. If something else took that
 * name meanwhile, the original goes beside it as `name (recovered).ext` instead
 * of replacing it or staying hidden under its temporary name.
 */
async function restore(folder: string, temp: string, name: string, move: JournaledMove): Promise<void> {
  try {
    await move(temp, name);
    return;
  } catch (error: unknown) {
    if (!isConflict(error)) throw error;
  }
  const extension = extname(name);
  const stem = `${name.slice(0, name.length - extension.length).slice(0, 200)} (recovered)`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await move(temp, await freeName(folder, stem, extension));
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
  // A folder move that stopped between reserving its name and moving onto it left an empty folder: remove that one.
  if (journal.reserved) await dropReservation(join(folder, journal.reserved.name), journal.reserved.node);
  delete journal.reserved;
  await writeJournal(journalPath, journal);
  const move = journaledMove(folder, journalPath, journal, fs);
  if (journal.phase === 2) {
    for (let index = Math.min(journal.done, journal.items.length - 1); index >= 0; index -= 1) {
      if (progress.undone.includes(index)) continue;
      const item = journal.items[index]!;
      const temp = join(folder, tempName(journal, index));
      const target = join(folder, item.to);
      const node = await nodeOf(target);
      const ours = node !== null && (item.node ? node === item.node : !(await exists(temp)));
      if (ours) await move(item.to, tempName(journal, index));
      progress.undone.push(index);
      await writeJournal(journalPath, journal);
    }
  }
  for (const [index, item] of journal.items.entries()) {
    if (progress.restored.includes(index)) continue;
    const temp = tempName(journal, index);
    if (await exists(join(folder, temp))) await restore(folder, temp, item.from, move);
    progress.restored.push(index);
    await writeJournal(journalPath, journal);
  }
}

/** On gateway start: rolls back a batch rename a crash interrupted. True when one was found. */
export async function recoverBatchRenames(homePath: string, fs: BatchRenameFs = defaultFs): Promise<boolean> {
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
  fs: BatchRenameFs = defaultFs,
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

  const journalPath = join(homePath, ...JOURNAL);
  const journal: Journal = { folder: rel, id: randomBytes(6).toString("hex"), items, phase: 1, done: 0 };
  await mkdir(join(homePath, JOURNAL[0], JOURNAL[1]), { recursive: true });
  try {
    await writeFile(journalPath, JSON.stringify(journal), { flag: "wx" });
  } catch (error: unknown) {
    // Another batch is running (or waiting for recovery).
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileJobError("busy");
    throw error;
  }
  const record = () => writeJournal(journalPath, journal);
  const move = journaledMove(folder.full, journalPath, journal, fs);
  try {
    for (const [index, item] of journal.items.entries()) {
      await move(item.from, tempName(journal, index));
      journal.done = index + 1;
      await record();
    }
    journal.phase = 2;
    journal.done = 0;
    await record();
    for (const [index, item] of journal.items.entries()) {
      await move(tempName(journal, index), item.to);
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
