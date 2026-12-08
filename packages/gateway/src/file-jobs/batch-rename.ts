import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename as fsRename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { z } from "zod/v4";
import { FILE_BATCH_RENAME_MAX, FileNameSchema } from "@matrix-os/contracts";
import { withOwnerFilePublishLock } from "../owner-file-mutations.js";
import {
  identityAt, inBrainVault, settleBrainMove,
  type BrainMoveIdentity, type PrepareBrainFileMoves, type TrackedBrainMovePlan,
} from "../files/brain-file-moves.js";
import type { FileMove } from "../files/files-moved.js";
import { renameWithoutReplacing } from "../rename-no-replace.js";
import { checkedJobPath, FileJobError, freeName } from "./archive.js";

/**
 * Batch Rename (F-11) with a journal, so a crash never leaves a folder half
 * renamed: every source first moves to a temporary name (which also makes
 * swaps safe), then each temporary name moves to its target. The journal
 * records the phase and progress; on the next start `recoverBatchRenames`
 * moves everything back to its original name.
 *
 * No step replaces an existing file: a terminal or an agent may create a name
 * the batch is about to use at any moment, and that file is theirs. No step
 * unlinks anything either: each entry moves with one no-replace rename, and
 * only while it is still the file the batch recorded.
 */

const JOURNAL = ["system", "file-jobs", "rename-journal.json"] as const;

const JournalSchema = z.object({
  folder: z.string().max(4096),
  id: z.string().regex(/^[0-9a-f]{12}$/),
  items: z.array(z.object({
    from: FileNameSchema,
    to: FileNameSchema,
    /** Which file the batch moved (see `nodeOf`), so every step only moves its own files. Absent in journals written before it was recorded. */
    node: z.string().max(96).optional(),
  })).max(FILE_BATCH_RENAME_MAX),
  phase: z.union([z.literal(1), z.literal(2)]),
  done: z.number().int().min(0),
  /**
   * D55: Brain recorded these moves before publication. Brain may reconcile on start before Files
   * does and settle an entry it sees published, so after a crash in phase 2 (the commit point) the
   * batch rolls forward instead of back.
   */
  tracked: z.boolean().optional(),
  /** Rollback progress, so a recovery that is itself interrupted never repeats a step (a swap would swap back). */
  rollback: z.object({
    undone: z.array(z.number().int().min(0)).max(FILE_BATCH_RENAME_MAX),
    restored: z.array(z.number().int().min(0)).max(FILE_BATCH_RENAME_MAX),
  }).optional(),
});
type Journal = z.infer<typeof JournalSchema>;

export interface BatchRenameFs {
  /**
   * Moves `from` to `to`; must fail with `FileJobError("conflict")` instead of replacing an existing `to`.
   * With `expected` (a `nodeOf` identity) it must move only that file, and fail with
   * `SourceChangedError` when something else is at `from` now.
   */
  rename(from: string, to: string, expected?: string): Promise<void>;
}

/** The entry at a source name is no longer the one the batch recorded (or is gone): it was left where it is. */
export class SourceChangedError extends FileJobError {
  constructor() {
    super("conflict");
    this.name = "SourceChangedError";
  }
}

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";

/**
 * A rename that never replaces and never unlinks: one native no-replace rename
 * inside the folder (`renameWithoutReplacing`), for files, symlinks and folders
 * alike. With `expected` the entry at `from` is compared with that identity
 * through the folder's descriptor right before the rename, so a file another
 * writer put at the source name is left alone instead of being moved or removed.
 * With `homePath` the comparison and the rename run under the owner publish lock
 * for `from`, the lock sync and app saves take before they replace a file.
 * A filesystem without a no-replace rename is refused with `unavailable`.
 */
export async function moveWithoutReplacing(from: string, to: string, expected?: string, homePath?: string): Promise<void> {
  if (dirname(from) !== dirname(to)) throw new FileJobError("invalid_path");
  const [dev, ino] = (expected ?? "").split(":");
  const identity = dev && ino ? { dev: BigInt(dev), ino: BigInt(ino) } : undefined;
  const rename = () => renameWithoutReplacing(dirname(from), basename(from), basename(to), identity);
  const outcome = homePath
    ? await withOwnerFilePublishLock(homePath, from, async (lock) => {
      await lock.assertHeld();
      return rename();
    })
    : await rename();
  if (outcome === "renamed") return;
  if (outcome === "occupied") throw new FileJobError("conflict");
  if (outcome === "unsupported") throw new FileJobError("unavailable");
  if (expected) throw new SourceChangedError();
  throw new FileJobError("not_found");
}

const fsFor = (homePath: string): BatchRenameFs => ({ rename: (from, to, expected) => moveWithoutReplacing(from, to, expected, homePath) });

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

const isConflict = (error: unknown) => error instanceof FileJobError && error.code === "conflict" && !(error instanceof SourceChangedError);

/** Moves one entry of the batch's folder to another name in it (both are plain names), if it is still `expected`. */
type FolderMove = (fromName: string, toName: string, expected?: string) => Promise<void>;

const folderMove = (folder: string, fs: BatchRenameFs): FolderMove =>
  (fromName, toName, expected) => fs.rename(join(folder, fromName), join(folder, toName), expected);

/**
 * Puts a staged file back at its original name. If something else took that
 * name meanwhile, the original goes beside it as `name (recovered).ext` instead
 * of replacing it or staying hidden under its temporary name.
 */
async function restore(folder: string, temp: string, name: string, move: FolderMove, expected?: string): Promise<void> {
  try {
    await move(temp, name, expected);
    return;
  } catch (error: unknown) {
    if (!isConflict(error)) throw error;
  }
  const extension = extname(name);
  const stem = `${name.slice(0, name.length - extension.length).slice(0, 200)} (recovered)`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await move(temp, await freeName(folder, stem, extension), expected);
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
 * taken back when it is the file the batch moved there; the move itself checks
 * that again, so a file that replaced it in between stays where it is.
 */
async function rollBack(homePath: string, journalPath: string, journal: Journal, fs: BatchRenameFs): Promise<void> {
  const folder = batchFolder(homePath, journal.folder).full;
  const progress = journal.rollback ??= { undone: [], restored: [] };
  await writeJournal(journalPath, journal);
  const move = folderMove(folder, fs);
  /** A step whose entry is no longer the batch's is skipped: that entry belongs to someone else now. */
  const unlessChanged = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (error: unknown) {
      if (!(error instanceof SourceChangedError)) throw error;
      console.warn("[file-jobs] A rolled-back entry was replaced meanwhile; it was left in place");
    }
  };
  if (journal.phase === 2) {
    for (let index = Math.min(journal.done, journal.items.length - 1); index >= 0; index -= 1) {
      if (progress.undone.includes(index)) continue;
      const item = journal.items[index]!;
      const temp = join(folder, tempName(journal, index));
      const target = join(folder, item.to);
      const node = await nodeOf(target);
      const ours = node !== null && (item.node ? node === item.node : !(await exists(temp)));
      if (ours) await unlessChanged(() => move(item.to, tempName(journal, index), item.node));
      progress.undone.push(index);
      await writeJournal(journalPath, journal);
    }
  }
  for (const [index, item] of journal.items.entries()) {
    if (progress.restored.includes(index)) continue;
    const temp = tempName(journal, index);
    if (await exists(join(folder, temp))) await unlessChanged(() => restore(folder, temp, item.from, move, item.node));
    progress.restored.push(index);
    await writeJournal(journalPath, journal);
  }
}

/**
 * Completes a tracked batch a crash interrupted after its commit point: every entry still at its
 * temporary name moves to its target. A target someone took meanwhile is never replaced; that entry
 * goes back to its original name (or beside it). Progress is recorded after each step.
 */
async function rollForward(homePath: string, journalPath: string, journal: Journal, fs: BatchRenameFs): Promise<void> {
  const folder = batchFolder(homePath, journal.folder).full;
  const move = folderMove(folder, fs);
  for (let index = journal.done; index < journal.items.length; index += 1) {
    const item = journal.items[index]!;
    const temp = tempName(journal, index);
    if (await exists(join(folder, temp))) {
      try {
        await move(temp, item.to, item.node);
      } catch (error: unknown) {
        if (error instanceof SourceChangedError) {
          console.warn("[file-jobs] A staged entry was replaced meanwhile; it was left in place");
        } else if (isConflict(error)) {
          console.warn("[file-jobs] A tracked batch target was taken meanwhile; that entry went back");
          await restore(folder, temp, item.from, move, item.node);
        } else {
          throw error;
        }
      }
    }
    journal.done = index + 1;
    await writeJournal(journalPath, journal);
  }
}

/** On gateway start: rolls back (or, for a tracked batch past its commit point, completes) a batch rename a crash interrupted. True when one was found. */
export async function recoverBatchRenames(homePath: string, fs: BatchRenameFs = fsFor(homePath)): Promise<boolean> {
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
  if (journal.success) {
    // A rollback already under way is finished as a rollback.
    if (journal.data.tracked && journal.data.phase === 2 && !journal.data.rollback) await rollForward(homePath, journalPath, journal.data, fs);
    else await rollBack(homePath, journalPath, journal.data, fs);
  }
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
  fs: BatchRenameFs = fsFor(homePath),
  prepareTrackedMove?: PrepareBrainFileMoves,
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

  // D55: Brain records tracked moves before anything is published, then learns each entry's
  // confirmed outcome. A crash in between is reconciled from the disk on the next start.
  let tracked: { plan: TrackedBrainMovePlan; moves: Array<FileMove & { identity: BrainMoveIdentity | null }> } | null = null;
  if (prepareTrackedMove) {
    const [root, canonicalFolder] = await Promise.all([realpath(homePath), realpath(folder.full)]);
    const prefix = relative(root, canonicalFolder).split(sep).join("/");
    if (prefix === ".." || prefix.startsWith("../")) throw new FileJobError("invalid_path");
    const fromFolder = (name: string) => prefix ? `${prefix}/${name}` : name;
    const moves = await Promise.all(items.map(async ({ from, to }) => ({
      from: fromFolder(from),
      to: fromFolder(to),
      identity: await identityAt(join(folder.full, from)),
    })));
    if (moves.some(({ from, to }) => inBrainVault(from) || inBrainVault(to))) {
      const plan = await prepareTrackedMove(moves.map(({ identity, ...move }) => identity ? { ...move, identity } : move));
      if (plan.kind === "blocked") throw new FileJobError("brain_tracked");
      if (plan.kind === "tracked") tracked = { plan, moves };
    }
  }
  /** Settles every entry the disk now shows at `at` with its prepared identity; others stay pending in Brain. */
  const settleConfirmed = async (outcome: "published" | "rolled_back") => {
    if (!tracked) return;
    for (const [index, move] of tracked.moves.entries()) {
      const item = items[index]!;
      const at = join(folder.full, outcome === "published" ? item.to : item.from);
      try {
        const current = await identityAt(at);
        if (!move.identity || !current || current.dev !== move.identity.dev || current.ino !== move.identity.ino
          || current.birthtimeNs !== move.identity.birthtimeNs) continue;
      } catch (error: unknown) {
        console.warn("[file-jobs] Could not confirm a tracked entry:", error instanceof Error ? error.name : "UnknownError");
        continue;
      }
      try {
        await settleBrainMove(tracked.plan, { from: move.from, to: move.to, outcome });
      } catch (error: unknown) {
        console.warn("[file-jobs] Brain kept a batch entry pending:", outcome, error instanceof Error ? error.name : "UnknownError");
      }
    }
  };

  const journalPath = join(homePath, ...JOURNAL);
  const journal: Journal = { folder: rel, id: randomBytes(6).toString("hex"), items, phase: 1, done: 0, ...(tracked ? { tracked: true } : {}) };
  await mkdir(join(homePath, JOURNAL[0], JOURNAL[1]), { recursive: true });
  try {
    await writeFile(journalPath, JSON.stringify(journal), { flag: "wx" });
  } catch (error: unknown) {
    // Another batch is running (or waiting for recovery).
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileJobError("busy");
    throw error;
  }
  const record = () => writeJournal(journalPath, journal);
  const move = folderMove(folder.full, fs);
  try {
    for (const [index, item] of journal.items.entries()) {
      await move(item.from, tempName(journal, index), item.node);
      journal.done = index + 1;
      await record();
    }
    journal.phase = 2;
    journal.done = 0;
    await record();
    for (const [index, item] of journal.items.entries()) {
      await move(tempName(journal, index), item.to, item.node);
      journal.done = index + 1;
      await record();
    }
  } catch (error: unknown) {
    console.warn("[file-jobs] Batch rename failed; rolling back:", error instanceof Error ? error.name : "UnknownError");
    await rollBack(homePath, journalPath, journal, fs);
    await rm(journalPath, { force: true });
    await settleConfirmed("rolled_back");
    throw error instanceof FileJobError ? error : new FileJobError("unavailable");
  }
  await rm(journalPath, { force: true });
  await settleConfirmed("published");
  return journal.items.length;
}
