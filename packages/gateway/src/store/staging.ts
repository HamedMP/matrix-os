import { randomUUID } from "node:crypto";
import { lstat, opendir,readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isFsError, pinDirectory, type PinnedDirectory } from "../app-gallery/pinned-directory.js";
import { resolveWithinHome } from "../path-security.js";
import { z } from "zod/v4";
import { StoreError, StoreSlugSchema } from "@matrix-os/contracts/store";

/** Installs and updates staging at once on this computer; one more is `busy`. */
export const STAGING_SLOTS = 4;
/** Install staging nobody is writing for this long was left by a crash or a stopped gateway. */
export const STAGING_MAX_AGE_MS = 60 * 60_000;
const SWEEP_INTERVAL_MS = 10 * 60_000;
const SWEEP_MAX_ENTRIES = 500;
const NAME_SCAN_FACTOR = 20;
const JOB_UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// Early update attempts used a millisecond timestamp instead of a UUID.
const INSTALL_STAGE_NAME = new RegExp(`^(?:${JOB_UUID}|update-[a-z][a-z0-9-]{0,47}-(?:${JOB_UUID}|[0-9]{13}))$`);

/**
 * The staging folders an install or update is writing right now (absolute paths). Bounded by
 * STAGING_SLOTS; an entry leaves when its install settles, so nothing here outlives its work.
 */
const activeStages = new Set<string>();

/** Reserves a staging folder for a running install; call the returned function when it settles. */
export function enterStage(stage: string): () => void {
  if (activeStages.size >= STAGING_SLOTS) throw new StoreError("busy");
  activeStages.add(stage);
  return () => { activeStages.delete(stage); };
}

/** Small gateway state files. All IO uses pinned directories and one crash-recoverable temp name. */
export function createStoreStateFile<T>(
  homePath: string, area: "jobs" | null, name: "state.json" | "reports.json" | "checkpoint-scan.json", schema: z.ZodType<T>, maxBytes: number,
) {
  async function access<R>(create: boolean, operation: (directory: PinnedDirectory) => Promise<R>): Promise<R | undefined> {
    const directories: PinnedDirectory[] = [];
    try {
      let directory = await pinDirectory(homePath);
      directories.push(directory);
      for (const component of ["data", "store-staging", ...(area ? [area] : [])]) {
        directory = await (create ? directory.ensureChild(component) : directory.child(component));
        directories.push(directory);
      }
      return await operation(directory);
    } catch (error) {
      if (!create && isFsError(error, "ENOENT")) return undefined;
      throw error;
    } finally {
      for (const directory of directories.reverse()) await directory.close();
    }
  }

  return {
    read: () => access(false, async directory => schema.parse(JSON.parse((await directory.readFile(name, maxBytes)).toString("utf8")))),
    async write(value: T): Promise<void> {
      const serialized = JSON.stringify(value);
      if (Buffer.byteLength(serialized) > maxBytes) throw new StoreError("busy");
      await access(true, async directory => {
        const path = join(directory.path, name);
        const temporary = `${path}.tmp`;
        const info = await lstat(temporary).catch((error: unknown) => {
          if (isFsError(error, "ENOENT")) return null;
          throw error;
        });
        if (info) {
          if (!info.isFile() || info.nlink !== 1) throw new StoreError("unavailable");
          await rm(temporary);
        }
        let written = false;
        try {
          await writeFile(temporary, serialized, { flag: "wx", mode: 0o600 });
          await rename(temporary, path);
          written = true;
        } finally {
          if (!written) await rm(temporary, { force: true });
        }
      });
    },
  };
}

/**
 * What an install or update changes besides the app folder, saved before the first change so a
 * gateway that stops before the publish can put it back at its next start
 * (reconcileInterruptedInstalls). One file per app: data/store-staging/checkpoints/<slug>.json,
 * written tmp + rename, removed after the publish (after the commit of its tables, when it has
 * any) or after a complete rollback.
 *
 * The file's format is frozen: gateways already deployed read it with a strict schema and their
 * start-up recovery removes a file they cannot read, so a field added here would make a rollback
 * to one of them erase an undecided checkpoint. What newer builds add (`written`) is kept in a
 * file of its own that those builds never look at (data/store-staging/checkpoint-writes).
 */
const WrittenSchema = z.strictObject({
  grant: z.object({ services: z.record(z.string(), z.array(z.string())) }).nullable(),
  recordSha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const CheckpointSchema = z.strictObject({
  slug: StoreSlugSchema,
  listingId: z.string().min(1).max(96),
  startedAt: z.iso.datetime(),
  /** An update: the previous app is moved to Trash before the new one is published. */
  replacing: z.boolean(),
  /** The app's grant entry and install record (the file's text) as they were; null: there was none. */
  previousGrant: z.object({ services: z.record(z.string(), z.array(z.string())) }).nullable(),
  previousRecord: z.string().max(4 * 1024 * 1024).nullable(),
  /** Where the previous app went, known only once the move returned. */
  trash: z.strictObject({ trashPath: z.string().regex(/^\.trash\/[0-9a-f-]{36}$/), entryId: z.uuid() }).nullable(),
  /**
   * Set when the app is published inside the transaction that creates its tables. The checkpoint
   * then stays until that transaction committed: `token` is its commit marker in the owner
   * database, `versionId` the version that was published. Absent in older checkpoints.
   */
  commit: z.strictObject({ token: z.uuid(), versionId: z.string().min(1).max(120) }).nullable().optional(),
  /**
   * What this install or update writes over `previousGrant` and `previousRecord`: the grant entry
   * (null: none) and the SHA-256 of the install record's text. A rollback puts the previous ones
   * back only over these: an entry or a record that is neither was changed since (a policy edit
   * by the owner, an uninstall) and is newer. Absent in older checkpoints. Never written into the
   * checkpoint file itself (see above); a build that did is still read.
   */
  written: WrittenSchema.optional(),
});
export type InstallCheckpoint = z.infer<typeof CheckpointSchema>;
/** `written`, bound to the checkpoint it belongs to by its app and start time. */
const CheckpointWritesSchema = z.strictObject({ slug: StoreSlugSchema, startedAt: z.iso.datetime(), written: WrittenSchema });

/**
 * A checkpoint file as a reader finds it.
 * - `checkpoint`: this build reads it.
 * - `checkpoint: null, unknownFormat: true`: a journal (a regular file holding a JSON object, or
 *   one too large to read) in a shape this build has no reader for, such as a later build's after
 *   a rollback. It is kept, and its app is undecided until a build that reads it decides.
 * - `checkpoint: null` alone: not a journal (a symlink, not JSON): nothing can be put back from it.
 */
export type SavedInstallCheckpoint = { checkpoint: InstallCheckpoint; unknownFormat?: undefined } | { checkpoint: null; unknownFormat?: true };

const MAX_CHECKPOINT_BYTES = 5 * 1024 * 1024;
const MAX_CHECKPOINTS = 50;
const CHECKPOINT_FILE = /^([a-z][a-z0-9-]{0,47})\.json$/;
const CHECKPOINT_TMP = /^[a-z][a-z0-9-]{0,47}\.json\.[0-9a-f-]{36}\.tmp$/;
const checkpointDir = (homePath: string) => join(homePath, "data/store-staging/checkpoints");
const checkpointWritesDir = (homePath: string) => join(homePath, "data/store-staging/checkpoint-writes");
type CheckpointFolder = "checkpoints" | "checkpoint-writes";

/**
 * Runs `operation` on one of the two checkpoint folders, opened as the real folder it is: no
 * step of data/store-staging/<folder> is followed when it is a symlink (a restored or tampered
 * home), so nothing is listed, written or removed in a folder the link points at. Everything that
 * writes, removes or lists checkpoints goes through here. `operation` gets the open folder; its
 * path stays that folder whatever happens to the names above it.
 * - A step that is a link or not a folder: `unavailable`, and nothing is touched (fail closed).
 * - The folder is absent: created with `create`, otherwise undefined and `operation` does not run.
 */
async function inCheckpointFolder<R>(
  homePath: string, folder: CheckpointFolder, create: boolean, operation: (directory: PinnedDirectory) => Promise<R>,
): Promise<R | undefined> {
  const opened: PinnedDirectory[] = [];
  try {
    let directory: PinnedDirectory;
    try {
      directory = await pinDirectory(homePath);
      opened.push(directory);
      for (const component of ["data", "store-staging", folder]) {
        directory = await (create ? directory.ensureChild(component) : directory.child(component));
        opened.push(directory);
      }
    } catch (error) {
      if (!create && isFsError(error, "ENOENT")) return undefined;
      if (isFsError(error, "ELOOP") || isFsError(error, "ENOTDIR")) {
        console.warn("[store] a checkpoint folder is a link or not a folder; it is left alone");
        throw new StoreError("unavailable");
      }
      throw error;
    }
    return await operation(directory);
  } finally {
    for (const directory of opened.reverse()) await directory.close();
  }
}

/**
 * When each app's checkpoint last appeared or went, as a count of such changes in this gateway
 * (the only process that writes checkpoints). A request that reads an app's files asks whether
 * the app's publication moved while it read: a check of the checkpoint alone, however late,
 * misses a release that was published and settled (kept or taken back) inside that time.
 * Bounded: the 256 apps changed last are kept. An app that was dropped counts as changed at the
 * newest change dropped, which can only refuse a request that then asks again.
 */
const MAX_TRACKED_CHECKPOINT_CHANGES = 256;
const checkpointChanges = new Map<string, number>();
let checkpointChangeCount = 0;
let droppedChangesThrough = 0;
const changeKey = (homePath: string, slug: string) => `${resolve(homePath)}\0${slug}`;

function noteCheckpointChange(homePath: string, slug: string): void {
  const key = changeKey(homePath, slug);
  // Re-inserted, so the map stays ordered by change and its first entry is the oldest.
  checkpointChanges.delete(key);
  checkpointChanges.set(key, checkpointChangeCount += 1);
  while (checkpointChanges.size > MAX_TRACKED_CHECKPOINT_CHANGES) {
    const [oldest, count] = checkpointChanges.entries().next().value!;
    checkpointChanges.delete(oldest);
    droppedChangesThrough = count;
  }
}

/** A mark to take before reading an app's files; see checkpointChangedSince. */
export function checkpointChangeMark(): number { return checkpointChangeCount; }

/** Whether the app's checkpoint was written or removed by this gateway after `mark` was taken. */
export function checkpointChangedSince(homePath: string, slug: string, mark: number): boolean {
  return (checkpointChanges.get(changeKey(homePath, slug)) ?? droppedChangesThrough) > mark;
}

async function writeJsonAtomic(homePath: string, folder: CheckpointFolder, slug: string, value: unknown): Promise<void> {
  await inCheckpointFolder(homePath, folder, true, async directory => {
    const path = join(directory.path, `${slug}.json`);
    const tmp = `${path}.${randomUUID()}.tmp`;
    let renamed = false;
    try {
      await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      await rename(tmp, path);
      renamed = true;
    } finally {
      if (!renamed) await rm(tmp, { force: true });
    }
  });
}

/**
 * Rejects (`unavailable`) when either checkpoint folder, or a folder above it, is a link or not
 * a folder. For everything that acts on what a checkpoint says (a rollback, a move to Trash, a
 * background watch): a single checkpoint is read by path, so a linked folder would be followed,
 * and the removal that ends the recovery would then refuse the link with the app already moved.
 * Asked first, nothing is touched on such a home. An absent folder is fine.
 */
export async function assertCheckpointFoldersNotLinked(homePath: string): Promise<void> {
  for (const folder of ["checkpoints", "checkpoint-writes"] as const) await inCheckpointFolder(homePath, folder, false, async () => undefined);
}

/** Removes one entry of a checkpoint folder (the entry itself: a link is not followed). */
async function removeCheckpointEntry(homePath: string, folder: CheckpointFolder, name: string): Promise<void> {
  await inCheckpointFolder(homePath, folder, false, directory => rm(join(directory.path, name), { force: true }));
}

export async function writeInstallCheckpoint(homePath: string, checkpoint: InstallCheckpoint): Promise<void> {
  // Counted before the file is there (and once it is): a reader that took its mark before this
  // write finds either the change or the checkpoint, never neither.
  noteCheckpointChange(homePath, checkpoint.slug);
  const { written, ...frozen } = checkpoint;
  // What was written goes first, so a checkpoint of this build is never on disk without it. One
  // left by an earlier checkpoint of this app is not this one's (and would not match its start time).
  if (written) await writeJsonAtomic(homePath, "checkpoint-writes", checkpoint.slug, { slug: checkpoint.slug, startedAt: checkpoint.startedAt, written });
  else await removeCheckpointEntry(homePath, "checkpoint-writes", `${checkpoint.slug}.json`);
  await writeJsonAtomic(homePath, "checkpoints", checkpoint.slug, frozen);
  noteCheckpointChange(homePath, checkpoint.slug);
}

export async function removeInstallCheckpoint(homePath: string, slug: string): Promise<void> {
  // Counted before the file goes, for the same reason as a write.
  noteCheckpointChange(homePath, slug);
  await removeCheckpointEntry(homePath, "checkpoints", `${slug}.json`);
  await removeCheckpointEntry(homePath, "checkpoint-writes", `${slug}.json`);
}

/** What this build wrote for the checkpoint that started at `startedAt`; undefined when there is none for it. */
async function readCheckpointWrites(homePath: string, slug: string, startedAt: string): Promise<InstallCheckpoint["written"]> {
  const path = join(checkpointWritesDir(homePath), `${slug}.json`);
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAX_CHECKPOINT_BYTES) return undefined;
    const parsed = CheckpointWritesSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success && parsed.data.slug === slug && parsed.data.startedAt === startedAt ? parsed.data.written : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** One checkpoint file, read and nothing else. undefined: no such file. */
async function readCheckpointFile(homePath: string, slug: string): Promise<SavedInstallCheckpoint | undefined> {
  const path = join(checkpointDir(homePath), `${slug}.json`);
  try {
    const info = await lstat(path);
    if (!info.isFile()) return { checkpoint: null };
    if (info.size > MAX_CHECKPOINT_BYTES) return { checkpoint: null, unknownFormat: true };
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    const parsed = CheckpointSchema.safeParse(value);
    if (!parsed.success || parsed.data.slug !== slug) {
      return typeof value === "object" && value !== null && !Array.isArray(value) ? { checkpoint: null, unknownFormat: true } : { checkpoint: null };
    }
    const written = parsed.data.written ?? await readCheckpointWrites(homePath, slug, parsed.data.startedAt);
    return { checkpoint: written ? { ...parsed.data, written } : parsed.data };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (error instanceof SyntaxError) return { checkpoint: null };
    throw error;
  }
}

/**
 * One app's checkpoint, for a running gateway: it reads that one file and changes nothing, so it
 * can be asked while other apps' installs are writing theirs. null: the app has no checkpoint.
 * `checkpoint: null`: a file is there that is not a readable checkpoint (SavedInstallCheckpoint).
 */
export async function readInstallCheckpoint(homePath: string, slug: string): Promise<SavedInstallCheckpoint | null> {
  if (!StoreSlugSchema.safeParse(slug).success) return null;
  return await readCheckpointFile(homePath, slug) ?? null;
}

/**
 * Whether the app's last publication is still undecided: its checkpoint waits for the commit
 * result of its tables, or is in a format this build cannot read. Nothing may be published over
 * such a checkpoint, and the app is neither installed nor failed until it is decided.
 */
export function isUndecidedCheckpoint(saved: SavedInstallCheckpoint | null): boolean {
  return saved !== null && (saved.checkpoint ? Boolean(saved.checkpoint.commit) : saved.unknownFormat === true);
}

/**
 * The checkpoints on disk: at most 50 this build reads, then at most 50 it does not. A file that
 * is not a readable checkpoint is reported with `checkpoint: null` (SavedInstallCheckpoint).
 * Read-only: a temporary file may be another install's checkpoint between its write and its
 * rename, and is left alone (sweepInstallCheckpointTemporaries removes what a crash left, at a start).
 *
 * The two kinds are counted apart, and the readable ones come first. A journal in an unknown
 * format is kept for as long as no build decides it, so it is found again by every pass: counted
 * together, fifty of them that sort ahead would fill every pass and a checkpoint that can be
 * decided would never be read. Bounded all the same: at most 500 checkpoint names are looked at
 * (a crash's temporary files do not use them up), each file is read alone and is at most 5 MiB.
 * A folder that holds more than one pass looks at is covered over several starts (`advance`).
 */
export async function readInstallCheckpoints(
  homePath: string,
  /**
   * `advance`: this pass starts where the last advancing pass stopped in the folder's listing,
   * and saves where it stopped itself (data/store-staging/checkpoint-scan.json), so a folder with
   * more checkpoints than one pass looks at is covered over the next starts, around and around.
   * Only the start-up recovery advances. Every other reader looks at the names that pass looked at.
   */
  options: { advance?: boolean } = {},
): Promise<({ slug: string } & SavedInstallCheckpoint)[]> {
  // A checkpoint past the names looked at stays on disk, and its app stays undecided (every
  // reader of one app's checkpoint still finds it) until a later start reaches it.
  const scan = await readCheckpointScan(homePath);
  const skip = options.advance ? scan.next : scan.from;
  const found = await inCheckpointFolder(homePath, "checkpoints", false,
    directory => namesFrom(directory.path, SWEEP_MAX_ENTRIES, name => CHECKPOINT_FILE.test(name), skip));
  if (options.advance && found) await saveCheckpointScan(homePath, scan, { from: skip, next: found.next > MAX_SCAN_SKIP ? 0 : found.next });
  const names = found?.names ?? [];
  const readable: ({ slug: string } & SavedInstallCheckpoint)[] = [];
  const unreadable: ({ slug: string } & SavedInstallCheckpoint)[] = [];
  for (const name of names.sort()) {
    if (readable.length >= MAX_CHECKPOINTS) break;
    const slug = CHECKPOINT_FILE.exec(name)![1]!;
    let saved: SavedInstallCheckpoint | undefined;
    try { saved = await readCheckpointFile(homePath, slug); }
    catch (error) {
      // A file that cannot be opened (EACCES on a restored home, an I/O error) is one checkpoint
      // nobody can decide, not the end of the pass: it is kept and counted with the journals
      // this build cannot read, and the checkpoints after it are still read.
      console.warn("[store] install checkpoint not opened", error instanceof Error && "code" in error ? String(error.code) : "UnknownError");
      saved = { checkpoint: null, unknownFormat: true };
    }
    if (saved === undefined) continue;
    if (saved.checkpoint) readable.push({ slug, ...saved });
    else if (unreadable.length < MAX_CHECKPOINTS) unreadable.push({ slug, ...saved });
  }
  return [...readable, ...unreadable];
}

/**
 * Removes the temporary checkpoint files a crash left between a write and its rename (at most 500
 * a run). Only for a moment when no install can be writing one: the start-up recovery, which runs
 * before any install or update, with the owner-file lock held (every checkpoint writer holds it).
 */
export async function sweepInstallCheckpointTemporaries(homePath: string): Promise<void> {
  // Both folders are opened as real folders (inCheckpointFolder): one that is a symlink is not
  // swept and stops the sweep, so a file is only ever removed from a checkpoint folder itself.
  // The entry is what is removed: an entry that is a link loses the link, never its target.
  await inCheckpointFolder(homePath, "checkpoints", false, async directory => {
    for (const name of await firstNames(directory.path, SWEEP_MAX_ENTRIES)) if (CHECKPOINT_TMP.test(name)) await rm(join(directory.path, name), { force: true });
  });
  // The same for what is kept beside the checkpoints, and for an entry whose checkpoint is gone
  // (removed by an earlier build, which does not know this folder, or by a stop between the two
  // removals). Each entry's checkpoint is looked for by name: the checkpoint folder is never listed for it.
  await inCheckpointFolder(homePath, "checkpoint-writes", false, async writes => {
    const hasCheckpoint = async (name: string) => await inCheckpointFolder(homePath, "checkpoints", false, directory => entryExists(join(directory.path, name))) ?? false;
    for (const name of await firstNames(writes.path, SWEEP_MAX_ENTRIES)) {
      if (CHECKPOINT_TMP.test(name) || (CHECKPOINT_FILE.test(name) && !await hasCheckpoint(name))) await rm(join(writes.path, name), { force: true });
    }
  });
}

/**
 * The first `max` names in a folder (none when it is absent), read one entry at a time: a folder
 * that grew very large is never held in memory whole. With `wanted`, the first `max` names it
 * accepts: other names are passed over without using the budget up, for at most
 * NAME_SCAN_FACTOR times `max` entries in all.
 */
async function firstNames(dir: string, max: number, wanted?: (name: string) => boolean): Promise<string[]> {
  let entries: Awaited<ReturnType<typeof opendir>>;
  try { entries = await opendir(dir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const names: string[] = [];
  let seen = 0;
  // Leaving the loop closes the folder.
  for await (const entry of entries) {
    if (!wanted || wanted(entry.name)) names.push(entry.name);
    if (names.length >= max || (seen += 1) >= max * NAME_SCAN_FACTOR) break;
  }
  return names;
}

/**
 * Up to `max` names `wanted` accepts, starting `skip` entries into the folder's listing and going
 * around to its start when the listing ends, so a pass never covers an entry twice. `next` is
 * where a following pass goes on: the entry after the last one looked at, or 0 once the whole
 * listing was covered. Bounded like firstNames: `max` names and NAME_SCAN_FACTOR times `max`
 * entries looked at, one entry at a time (the entries skipped are only passed over).
 *
 * The listing's order is the filesystem's and can shift when entries come and go between passes:
 * an entry can then be missed by one round and is reached by a later one.
 */
async function namesFrom(dir: string, max: number, wanted: (name: string) => boolean, skip: number): Promise<{ names: string[]; next: number }> {
  const names: string[] = [];
  let seen = 0;
  /** Entries `first` up to `end` of the listing. Where it stopped for the bounds, or null at the end of that range. */
  const walk = async (first: number, end: number): Promise<number | null> => {
    let entries: Awaited<ReturnType<typeof opendir>>;
    try { entries = await opendir(dir); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    let index = 0;
    // Leaving the loop closes the folder.
    for await (const entry of entries) {
      if (index >= end) break;
      index += 1;
      if (index <= first) continue;
      if (wanted(entry.name)) names.push(entry.name);
      seen += 1;
      if (names.length >= max || seen >= max * NAME_SCAN_FACTOR) return index;
    }
    return null;
  };
  let stopped = await walk(skip, Number.POSITIVE_INFINITY);
  if (stopped === null && skip > 0) stopped = await walk(0, skip);
  return { names, next: stopped ?? 0 };
}

/** A pass never starts further into the listing than this; past it, the next one starts over. */
const MAX_SCAN_SKIP = 1_000_000;
const CheckpointScanSchema = z.strictObject({
  /** Where the last advancing pass started, and where the next one starts. */
  from: z.number().int().min(0).max(MAX_SCAN_SKIP),
  next: z.number().int().min(0).max(MAX_SCAN_SKIP),
});
type CheckpointScan = z.infer<typeof CheckpointScanSchema>;
const checkpointScanFile = (homePath: string) => createStoreStateFile(homePath, null, "checkpoint-scan.json", CheckpointScanSchema, 256);

/** Where the passes are. One that cannot be read starts over from the beginning of the listing. */
async function readCheckpointScan(homePath: string): Promise<CheckpointScan> {
  try { return await checkpointScanFile(homePath).read() ?? { from: 0, next: 0 }; }
  catch (error) {
    console.warn("[store] checkpoint scan position not read", error instanceof Error ? error.name : "UnknownError");
    return { from: 0, next: 0 };
  }
}

/** Saved only when it moved. A position that cannot be saved costs a repeated pass, nothing else. */
async function saveCheckpointScan(homePath: string, before: CheckpointScan, after: CheckpointScan): Promise<void> {
  if (before.from === after.from && before.next === after.next) return;
  try { await checkpointScanFile(homePath).write(after); }
  catch (error) { console.warn("[store] checkpoint scan position not saved", error instanceof Error ? error.name : "UnknownError"); }
}

async function entryExists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

/**
 * Removes abandoned install staging: folders under data/store-staging/installs that no running
 * install owns and that were last written more than an hour ago. A failed install removes its own
 * staging; this covers a crash or a restart in the middle of one.
 * - Only `installs` is swept. Drafts (data/store-staging/drafts) belong to the drafts module and
 *   are never removed by age; install checkpoints are removed by the reconcile at start.
 * - Symlink-safe: every entry is lstat-ed. A symlink is neither followed nor removed, a staging
 *   root that is not a real folder is not swept at all, and removal never follows a link inside.
 * - Bounded: at most 500 entries a run. The timer is unref'd and cleared by close().
 */
export function createStoreStagingSweeper(options: { homePath: string; intervalMs?: number; maxAgeMs?: number; now?: () => number }) {
  const root = resolveWithinHome(options.homePath, "data/store-staging/installs")!;
  const now = options.now ?? Date.now;
  const maxAgeMs = options.maxAgeMs ?? STAGING_MAX_AGE_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<number> | null = null;
  let closed = false;

  async function sweep(): Promise<number> {
    if (closed || process.platform !== "linux") return 0;
    let directory: PinnedDirectory;
    try { directory = await pinDirectory(root); }
    catch (error) {
      if (isFsError(error, "ENOENT") || isFsError(error, "ELOOP") || isFsError(error, "ENOTDIR")) return 0;
      throw error;
    }
    try {
      let removed = 0;
      let seen = 0;
      for await (const entry of await directory.entries()) {
        if (closed || (seen += 1) > SWEEP_MAX_ENTRIES) break;
        if (!INSTALL_STAGE_NAME.test(entry.name) || activeStages.has(join(root, entry.name))) continue;
        const path = join(directory.path, entry.name);
        let info;
        try { info = await lstat(path); }
        catch (error) { if (isFsError(error, "ENOENT")) continue; throw error; }
        if (!info.isDirectory() || now() - info.mtimeMs < maxAgeMs) continue;
        if (closed || activeStages.has(join(root, entry.name))) continue;
        await rm(path, { recursive: true, force: true });
        removed += 1;
      }
      return removed;
    } finally { await directory.close(); }
  }

  /** One sweep at a time: a run that is still going is the run a second caller gets. */
  function sweepOnce(): Promise<number> {
    running ??= sweep().finally(() => { running = null; });
    return running;
  }

  return {
    sweepOnce,
    start(): void {
      if (closed || timer) return;
      timer = setInterval(() => {
        sweepOnce().catch((error: unknown) => console.warn("[store] staging sweep failed", error instanceof Error ? error.name : "UnknownError"));
      }, options.intervalMs ?? SWEEP_INTERVAL_MS);
      timer.unref();
    },
    close(): void {
      closed = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type StoreStagingSweeper = ReturnType<typeof createStoreStagingSweeper>;
