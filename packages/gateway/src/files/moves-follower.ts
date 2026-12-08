import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { FILE_BATCH_RENAME_MAX } from "@matrix-os/contracts";
import type { FileMove, FilesMovedListener } from "./files-moved.js";

/**
 * Makes tags and Recent files follow a rename even when their database is down
 * at that moment. A move is tried three times with a short backoff. One that
 * still fails is written to a small file in the home and applied later, in
 * order: on the next rename, and when the WS-9 module starts.
 *
 * Moves are order-dependent (a swap applied twice swaps back), so nothing is
 * applied ahead of a waiting move, and every move carries an id the repository
 * records in the same transaction: a move whose answer was lost, or that is
 * replayed after a crash, is applied once.
 *
 * Not covered: a process that stops between the rename on disk and this
 * follower's first attempt leaves no record (the rename routes report after the
 * commit), and there is no `files.moved` event for other consumers yet.
 */
/**
 * `late` is true for a move that waited in the file. The file may have been
 * tagged or opened under its new name while it waited, so a late move must merge
 * into what is at the destination instead of replacing it.
 */
export type ApplyMoves = (ownerId: string, moves: readonly FileMove[], moveId: string, late: boolean) => Promise<void>;

const PENDING_FILE = ["system", "file-jobs", "moves-pending.json"] as const;
/** Renames waiting for the database. Past this the newest is dropped and logged; the file never grows without bound. */
export const PENDING_MOVES_MAX = 500;
const ATTEMPTS = 3;

const PendingSchema = z.array(z.object({
  id: z.uuid(),
  ownerId: z.string().min(1).max(256),
  moves: z.array(z.object({ from: z.string().min(1).max(4096), to: z.string().min(1).max(4096) })).min(1).max(FILE_BATCH_RENAME_MAX),
})).max(PENDING_MOVES_MAX);
type Pending = z.infer<typeof PendingSchema>;

export function createMovesFollower(options: {
  homePath: string;
  apply: ApplyMoves;
  /** Waits between the attempts of one move. */
  retryDelaysMs?: readonly [number, number];
}) {
  const file = join(options.homePath, ...PENDING_FILE);
  const delays = options.retryDelaysMs ?? [100, 400];
  // One at a time: the file is read, changed and written back, and moves keep their order.
  let tail: Promise<unknown> = Promise.resolve();

  async function load(): Promise<Pending> {
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    try {
      return PendingSchema.parse(JSON.parse(raw));
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError) && !(error instanceof z.ZodError)) throw error;
      console.warn("[files] Unreadable list of waiting renames dropped");
      return [];
    }
  }

  async function save(pending: Pending): Promise<void> {
    if (pending.length === 0) {
      await rm(file, { force: true });
      return;
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(pending), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }

  async function attempt(record: Pending[number], attempts: number, late: boolean): Promise<boolean> {
    for (let tried = 0; tried < attempts; tried += 1) {
      if (tried > 0) await new Promise<void>((resolve) => setTimeout(resolve, delays[tried - 1] ?? 0));
      try {
        await options.apply(record.ownerId, record.moves, record.id, late);
        return true;
      } catch (error: unknown) {
        console.warn("[files] Tags and recents didn't follow a rename:", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return false;
  }

  /** Applies waiting moves oldest first, then `record`; whatever still fails waits in the file. Returns how many waiting moves were applied. */
  async function run(record: Pending[number] | null, backlogAttempts: number): Promise<number> {
    const before = await load();
    let pending = before;
    while (pending.length > 0 && (await attempt(pending[0]!, backlogAttempts, true))) pending = pending.slice(1);
    const applied = before.length - pending.length;
    if (record && !(pending.length === 0 && (await attempt(record, ATTEMPTS, false)))) {
      if (pending.length < PENDING_MOVES_MAX) pending = [...pending, record];
      else console.warn("[files] Too many renames are waiting for tags storage; one was not recorded");
    }
    if (pending !== before) await save(pending);
    return applied;
  }

  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work);
    tail = next.catch((error: unknown) => {
      console.warn("[files] Waiting renames could not be read or saved:", error instanceof Error ? error.name : "UnknownError");
    });
    return next;
  };

  const follow: FilesMovedListener = async (ownerId, moves) => {
    if (moves.length === 0) return;
    // While older moves wait, each gets one try per rename, so a database that is still down costs no backoff here.
    await serialized(() => run({ id: randomUUID(), ownerId, moves: moves.map(({ from, to }) => ({ from, to })) }, 1));
  };

  return {
    follow,
    /** On module start: applies the moves a past run could not. Resolves with how many were applied. */
    replay: (): Promise<number> => serialized(() => run(null, ATTEMPTS)),
  };
}
