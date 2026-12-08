import { lstat } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { withOwnerFilePublishLock } from "../owner-file-mutations.js";
import { renameWithinHomeWithoutReplacing } from "../rename-no-replace.js";
import type { StudioV2Port } from "../server/studio-v2-startup.js";
import type { FileMove } from "./files-moved.js";

/** D55: which disk entry moves, from a bigint lstat, so a replaced entry is never taken for it. */
export type BrainMoveIdentity = { dev: string; ino: string; birthtimeNs: string; kind: "file" | "directory" };
export type BrainFileMove = FileMove & { identity?: BrainMoveIdentity };
export type BrainMoveSettlement = { from: string; to: string; outcome: "published" | "rolled_back" };

/** Publish locks the caller already holds, so Brain does not take Files' own endpoint locks again. */
export type HeldPublishLocks = ReadonlyArray<{ absolutePath: string; lock: { assertHeld(): Promise<void> } }>;

type BrainMovePlan =
  | { kind: "untracked" }
  | { kind: "blocked" }
  | {
    kind: "tracked";
    /** Legacy (D34): verifies the whole batch published on disk. */
    commit(heldLocks?: HeldPublishLocks): Promise<void>;
    /** D55: one confirmed outcome per final entry; Brain keeps unsettled entries pending. */
    settle?(entry: BrainMoveSettlement, heldLocks?: HeldPublishLocks): Promise<void>;
  };
export type TrackedBrainMovePlan = Extract<BrainMovePlan, { kind: "tracked" }>;

export interface BrainFileMovesPort {
  /** Called with validated home-relative paths under the owner-file mutation guard. */
  prepare(ownerId: string, moves: readonly BrainFileMove[], heldLocks?: HeldPublishLocks): Promise<BrainMovePlan>;
  /** D55: reconciles recorded intents with the disk; the caller holds the owner-file guard. */
  recover?(ownerId: string): Promise<{ pending: number }>;
}

/** The identity Brain records for an entry, or null for anything but a file or directory. */
export function brainMoveIdentity(stat: BigIntStats): BrainMoveIdentity | null {
  if (!stat.isFile() && !stat.isDirectory()) return null;
  return { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs), kind: stat.isFile() ? "file" : "directory" };
}

const sameIdentity = (a: BrainMoveIdentity | null, b: BrainMoveIdentity | null) =>
  a !== null && b !== null && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs && a.kind === b.kind;

/** The identity at `path` now, or null when nothing (or no file/directory) is there. */
export async function identityAt(path: string): Promise<BrainMoveIdentity | null> {
  try {
    return brainMoveIdentity(await lstat(path, { bigint: true }));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Reports one confirmed outcome. A producer without `settle` (D34) only learns of a publication,
 * through `commit()`. A failed settlement leaves Brain's intent pending; it is never retried here.
 */
export async function settleBrainMove(plan: TrackedBrainMovePlan, entry: BrainMoveSettlement, heldLocks?: HeldPublishLocks): Promise<void> {
  if (plan.settle) return heldLocks ? plan.settle(entry, heldLocks) : plan.settle(entry);
  if (entry.outcome === "published") return heldLocks ? plan.commit(heldLocks) : plan.commit();
}

async function settleQuietly(plan: TrackedBrainMovePlan, entry: BrainMoveSettlement, heldLocks?: HeldPublishLocks): Promise<void> {
  try {
    await settleBrainMove(plan, entry, heldLocks);
  } catch (error: unknown) {
    console.warn("[files] Brain kept a file move pending:", entry.outcome, error instanceof Error ? error.name : "UnknownError");
  }
}

// swarm-stub: WS-7 provides this port from its Brain startup module.
export const BRAIN_FILE_MOVES_PORT: StudioV2Port<BrainFileMovesPort> = { id: "brain.fileMoves" };

export type BrainFileMovesSource = () => BrainFileMovesPort | null | Promise<BrainFileMovesPort | null>;

// One source per gateway app, scoped to its composer lifecycle.
const sources = new WeakMap<Hono, BrainFileMovesSource>();

export function attachBrainFileMoves(app: Hono, source: BrainFileMovesSource): () => void {
  sources.set(app, source);
  return () => { if (sources.get(app) === source) sources.delete(app); };
}

export const brainFileMovesFor = (app: Hono) => sources.get(app)?.() ?? null;
export const inBrainVault = (path: string) => path === "brain" || path.startsWith("brain/");

export type PrepareBrainFileMoves = (moves: readonly BrainFileMove[], heldLocks?: HeldPublishLocks) => Promise<BrainMovePlan>;

export function prepareBrainFileMoves(source: BrainFileMovesSource, ownerId: string | undefined): PrepareBrainFileMoves {
  return async (moves, heldLocks) => {
    const port = await source();
    if (!port) return { kind: "untracked" };
    if (!ownerId) throw new Error("Missing file owner");
    return heldLocks ? port.prepare(ownerId, moves, heldLocks) : port.prepare(ownerId, moves);
  };
}

export interface FileRenameResult {
  ok: boolean;
  error?: string;
  status?: number;
}

/**
 * The Files route already holds the owner-file guard. Lock both publish paths
 * in a fixed order so cooperating writers cannot replace the entry during a
 * rename or rollback. The metadata transaction belongs to the Brain port.
 */
export async function renameBrainFile(
  home: string,
  move: FileMove,
  prepare: PrepareBrainFileMoves,
): Promise<FileRenameResult> {
  const [first, second] = [join(home, move.from), join(home, move.to)].sort();
  const fromPath = join(home, move.from);
  const toPath = join(home, move.to);
  return withOwnerFilePublishLock(home, first!, (firstLock) =>
    withOwnerFilePublishLock(home, second!, async (secondLock) => {
      const stat = await lstat(fromPath, { bigint: true });
      const identity = brainMoveIdentity(stat);
      if (!identity) return { ok: false, error: "Invalid path", status: 400 };
      const heldLocks: HeldPublishLocks = [{ absolutePath: first!, lock: firstLock }, { absolutePath: second!, lock: secondLock }];
      const plan = await prepare([{ ...move, identity }], heldLocks);
      if (plan.kind === "blocked" || (plan.kind === "tracked" && !inBrainVault(move.to))) {
        return { ok: false, error: "Brain content cannot be moved here", status: 409 };
      }
      const tracked = plan.kind === "tracked" ? plan : null;
      const settle = (outcome: BrainMoveSettlement["outcome"]) => tracked ? settleQuietly(tracked, { ...move, outcome }, heldLocks) : undefined;

      const assertHeld = async () => {
        await firstLock.assertHeld();
        await secondLock.assertHeld();
      };
      await assertHeld();
      // dev:ino alone can name a replacement (inodes are reused); the creation time cannot.
      if (!sameIdentity(await identityAt(fromPath), identity)) return { ok: false, error: "Source changed", status: 409 };
      const outcome = await renameWithinHomeWithoutReplacing(home, move.from, move.to, stat, true);
      if (outcome === "occupied" || outcome === "unsupported") {
        // Nothing moved: the source is still at its name.
        await settle("rolled_back");
        return outcome === "occupied"
          ? { ok: false, error: "Destination already exists", status: 409 }
          : { ok: false, error: "File service unavailable", status: 503 };
      }
      // The source changed under us: no outcome is confirmed, so Brain keeps the move pending.
      if (outcome === "missing" || outcome === "changed") return { ok: false, error: "Source changed", status: 409 };

      if (tracked) {
        try {
          if (!sameIdentity(await identityAt(toPath), identity)) throw new Error("Published entry is not the prepared one");
          await settleBrainMove(tracked, { ...move, outcome: "published" }, heldLocks);
        } catch (error: unknown) {
          await assertHeld();
          const restored = await renameWithinHomeWithoutReplacing(home, move.to, move.from, stat);
          if (restored === "renamed" && sameIdentity(await identityAt(fromPath), identity)) {
            await settle("rolled_back");
          } else {
            // A writer outside the owner-file guard can occupy the old path.
            // Keep both entries and fail the request; never overwrite either. Brain keeps it pending.
            console.error("[files] Brain rename rollback could not restore the original location", restored);
          }
          throw error;
        }
      }
      return { ok: true };
    }));
}
