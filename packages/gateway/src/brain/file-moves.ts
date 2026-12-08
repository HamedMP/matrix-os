import { sql, type Kysely } from "kysely";
import { BrainFolderPathSchema, BrainNotePathSchema } from "@matrix-os/contracts/brain";
import { boundedProvenanceTransaction } from "../google-data/provenance/transaction.js";
import { OwnerFileLockBusyError, withOwnerFilePublishLock, type OwnerFileLockHandle } from "../owner-file-mutations.js";
import { resolveWithinHome } from "../path-security.js";
import type { BrainDatabase, BrainMoveRef } from "./database.js";
import { BrainError } from "./errors.js";
import { filesBatchMayRollBack, inspectMovePath, identityKey, type BrainMoveIdentity } from "./file-move-identity.js";
import { vaultRoot } from "./path-policy.js";
import {
  applyMoveIntent, intersects, loadMoveRefs, lockMoveSources, MAX_MOVE_REFS,
  MAX_PENDING_MOVES, MAX_PENDING_REFS, remapPath, type MoveIntent,
} from "./file-move-journal.js";

export { brainMoveIdentity, type BrainMoveIdentity } from "./file-move-identity.js";
export { assertBrainMoveWritable } from "./file-move-journal.js";
export type BrainFileMove = { from: string; to: string; identity?: BrainMoveIdentity };
export type BrainMoveSettlement = { from: string; to: string; outcome: "published" | "rolled_back" };
/** Locks the trusted caller already holds for the entire call, keyed by canonical absolute path. */
export type BrainMoveHeldLock = { absolutePath: string; lock: Pick<OwnerFileLockHandle, "assertHeld"> };
export type BrainFileMovePlan =
  | { kind: "untracked" }
  | { kind: "blocked" }
  | { kind: "tracked"; commit(heldLocks?: readonly BrainMoveHeldLock[]): Promise<void>;
      settle(entry: BrainMoveSettlement, heldLocks?: readonly BrainMoveHeldLock[]): Promise<void> };

export interface BrainFileMovesPort {
  /** Files holds the owner-file guard and passes validated, home-relative paths. */
  prepare(ownerId: string, moves: readonly BrainFileMove[], heldLocks?: readonly BrainMoveHeldLock[]): Promise<BrainFileMovePlan>;
  hasTrackedPaths(ownerId: string, paths: readonly string[]): Promise<boolean>;
  /** Caller holds the owner-file guard on startup or before source erasure. */
  recover(ownerId: string, sourceId?: string): Promise<{ pending: number }>;
  /** Reconcile overlapping moves under the owner's mutation guard before starting a new file mutation. */
  recoverPaths(ownerId: string, paths: readonly string[]): Promise<{ pending: number }>;
}

function vaultRelative(path: string): string | null {
  if (path === "brain") return "";
  return path.startsWith("brain/") ? path.slice("brain/".length) : null;
}

type BoundMove = Pick<MoveIntent, "from_path" | "to_path" | "disk_identity" | "refs">;
function overlaps(paths: readonly string[], entries: readonly Pick<BoundMove, "from_path" | "to_path">[]) {
  return entries.some((entry) => paths.some((path) => intersects(path, entry.from_path) || intersects(path, entry.to_path)));
}

function uncertainDisk(error: unknown): boolean {
  if (error instanceof BrainError) return error.code === "invalid" || error.code === "conflict";
  return error instanceof Error && "code" in error &&
    ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ESTALE", "EIO"].includes(String(error.code));
}

/** Multiple references may name the same leaf. In particular, a folder's inode alone cannot
 * prove the identity of a note an owner replaced inside it while the gateway was stopped. */
async function diskOutcome(home: string, intent: BoundMove): Promise<BrainMoveSettlement["outcome"] | null> {
  try {
    const from = await inspectMovePath(home, intent.from_path);
    const to = await inspectMovePath(home, intent.to_path);
    const published = from === null && to === intent.disk_identity;
    if (!published && (from !== intent.disk_identity || to !== null)) return null;
    const leaves = new Map(intent.refs.map((ref) => [ref.path, ref.identity]));
    for (const [path, expected] of leaves) {
      const currentPath = published ? remapPath(path, intent.from_path, intent.to_path) : path;
      if (await inspectMovePath(home, currentPath) !== expected) return null;
    }
    return published ? "published" : "rolled_back";
  } catch (error: unknown) {
    // A missing vault, a disappearing parent, or a temporarily unreadable mount leaves the evidence inconclusive.
    if (uncertainDisk(error)) return null;
    throw error;
  }
}

async function withMovePublishLocks(
  home: string, rows: MoveIntent[], borrowed: readonly BrainMoveHeldLock[],
  work: (assertHeld: () => Promise<void>) => Promise<void>,
) {
  const paths = new Set<string>();
  for (const row of rows) {
    paths.add(row.from_path);
    paths.add(row.to_path);
    for (const ref of row.refs) {
      paths.add(ref.path);
      paths.add(remapPath(ref.path, row.from_path, row.to_path));
    }
  }
  const targets = [...paths].map((path) => {
    const target = resolveWithinHome(vaultRoot(home), path);
    if (!target || !path || !BrainFolderPathSchema.safeParse(path).success) throw new BrainError("conflict");
    return target;
  }).sort();
  const held = new Map(borrowed.map(({ absolutePath, lock }) => [absolutePath, lock]));
  const locks: Array<BrainMoveHeldLock["lock"]> = [];
  const assertHeld = async () => { for (const lock of locks) await lock.assertHeld(); };
  const protect = async (index: number): Promise<void> => {
    if (index === targets.length) return work(assertHeld);
    const path = targets[index]!;
    const next = async (lock: BrainMoveHeldLock["lock"]) => {
      locks.push(lock);
      await protect(index + 1);
    };
    const borrowedLock = held.get(path);
    if (borrowedLock) return next(borrowedLock);
    // Some callers hold a subset in their own lock order. Never wait for a competing
    // writer here: release the acquired subset and leave the intent available to retry.
    return withOwnerFilePublishLock(home, path, next, { timeoutMs: 0 });
  };
  await protect(0);
}

export function createBrainFileMoves(db: Kysely<BrainDatabase>, ownerId: string, home: string): BrainFileMovesPort {
  const pending = () => db.selectFrom("brain_file_move_intents").where("owner_id", "=", ownerId);
  const settle = async (rows: MoveIntent[], required: BrainMoveSettlement["outcome"], heldLocks: readonly BrainMoveHeldLock[] = []) => {
    const active = await pending().selectAll().where("id", "in", rows.map((row) => row.id)).execute();
    if (!active.length) return;
    await withMovePublishLocks(home, active, heldLocks, async (assertHeld) => {
      await assertHeld();
      for (const row of active) if (await diskOutcome(home, row) !== required) throw new BrainError("conflict");
      await boundedProvenanceTransaction(db, async (tx) => {
        await lockMoveSources(tx, ownerId);
        for (const row of active) await applyMoveIntent(tx, ownerId, row.id, required === "published");
        await assertHeld();
      });
    });
  };
  const reconcile = async (rows: MoveIntent[], heldLocks?: readonly BrainMoveHeldLock[]) => {
    if (rows.length && await filesBatchMayRollBack(home)) return { pending: rows.length };
    let remaining = 0;
    for (const entry of rows) {
      const outcome = await diskOutcome(home, entry);
      if (outcome) {
        try {
          await settle([entry], outcome, heldLocks);
          continue;
        } catch (error: unknown) {
          // A concurrent DB writer can outlive the bounded row lock or statement timeout.
          // Keep this entry retryable while allowing unrelated recovery and startup to finish.
          const dbBusy = error instanceof Error && "code" in error && ["55P03", "57014", "40P01"].includes(String(error.code));
          if (!dbBusy && !(error instanceof OwnerFileLockBusyError) && !uncertainDisk(error)) throw error;
        }
      }
      remaining++;
    }
    return { pending: remaining };
  };
  const recoverPaths = async (requestOwnerId: string, paths: readonly string[], heldLocks?: readonly BrainMoveHeldLock[]) => {
    if (requestOwnerId !== ownerId) throw new BrainError("forbidden");
    const touched = paths.map(vaultRelative).filter((path) => path !== null);
    if (!touched.length) return { pending: 0 };
    const previous = await pending().select(["id", "from_path", "to_path"]).execute();
    const conflicts = previous.filter((entry) => overlaps(touched, [entry])).map((entry) => entry.id);
    if (!conflicts.length) return { pending: 0 };
    return reconcile(await pending().selectAll().where("id", "in", conflicts).execute(), heldLocks);
  };
  return {
    recoverPaths,
    async hasTrackedPaths(requestOwnerId, paths) {
      const withinVault = paths.map(vaultRelative).filter((path) => path !== null);
      if (!withinVault.length) return false;
      if (requestOwnerId !== ownerId) throw new BrainError("forbidden");
      if (overlaps(withinVault, await pending().select(["from_path", "to_path"]).execute())) return true;
      for (const path of withinVault) if ((await loadMoveRefs(db, ownerId, path, 1)).length) return true;
      return false;
    },
    async prepare(requestOwnerId, moves, heldLocks) {
      if (moves.length > MAX_PENDING_MOVES) return { kind: "blocked" };
      const touched = moves.flatMap(({ from, to }) => [vaultRelative(from), vaultRelative(to)]).filter((p) => p !== null);
      if (!touched.length) return { kind: "untracked" };
      if (requestOwnerId !== ownerId) return { kind: "blocked" };
      // Older Files can decline a prepared batch without a callback. Under its owner-file
      // guard, resolve any conflicting entry the previous caller left before taking a fresh snapshot.
      const paths = moves.flatMap(({ from, to }) => [from, to]);
      if ((await recoverPaths(requestOwnerId, paths, heldLocks)).pending) return { kind: "blocked" };
      const bound: BoundMove[] = [];
      let totalRefs = 0;
      for (const move of moves) {
        const from = vaultRelative(move.from);
        const to = vaultRelative(move.to);
        if (from === to) continue;
        if (to !== null && (await loadMoveRefs(db, ownerId, to, 1)).length) return { kind: "blocked" };
        if (from === null) continue;
        const refs = await loadMoveRefs(db, ownerId, from);
        if (!refs.length) continue;
        totalRefs += refs.length;
        if (!from || !to || intersects(from, to) || overlaps([from, to], bound) || refs.length > MAX_MOVE_REFS ||
          totalRefs > MAX_PENDING_REFS || refs.some((ref) => ref.busy)) return { kind: "blocked" };
        const original = await inspectMovePath(home, from);
        if (!original || (move.identity && original !== identityKey(move.identity)) || await inspectMovePath(home, to) !== null) return { kind: "blocked" };
        const leaves = new Map<string, string>([[from, original]]);
        const bindings: BrainMoveRef[] = [];
        for (const ref of refs) {
          if (!BrainNotePathSchema.safeParse(remapPath(ref.path, from, to)).success) return { kind: "blocked" };
          const identity = leaves.get(ref.path) ?? await inspectMovePath(home, ref.path);
          if (!identity || !identity.endsWith(":file")) return { kind: "blocked" };
          leaves.set(ref.path, identity);
          bindings.push({ kind: ref.kind, id: ref.id, path: ref.path, source_id: ref.source_id, identity });
        }
        bound.push({ from_path: from, to_path: to, disk_identity: original, refs: bindings });
      }
      if (!bound.length) return { kind: "untracked" };

      const journal = await boundedProvenanceTransaction(db, async (tx) => {
        await lockMoveSources(tx, ownerId);
        const existing = await tx.selectFrom("brain_file_move_intents").select(["from_path", "to_path",
          sql<number>`jsonb_array_length(refs)`.as("count")]).where("owner_id", "=", ownerId).execute();
        if (overlaps(touched, existing) || existing.length + bound.length > MAX_PENDING_MOVES ||
          existing.reduce((count, row) => count + row.count, totalRefs) > MAX_PENDING_REFS) return null;
        for (const entry of bound) {
          const current = await loadMoveRefs(tx, ownerId, entry.from_path);
          if (current.length !== entry.refs.length || current.some((row, i) => {
            const ref = entry.refs[i]!;
            return row.busy || row.id !== ref.id || row.path !== ref.path || row.kind !== ref.kind || row.source_id !== ref.source_id;
          })) return null;
        }
        return tx.insertInto("brain_file_move_intents").values(bound.map((entry) => ({
          ...entry, owner_id: ownerId, refs: JSON.stringify(entry.refs),
        }))).returningAll().execute();
      });
      if (!journal) return { kind: "blocked" };
      return {
        kind: "tracked",
        commit: (locks) => settle(journal, "published", locks),
        async settle(entry, locks) {
          const from = vaultRelative(entry.from);
          const to = vaultRelative(entry.to);
          const row = journal.find((r) => r.from_path === from && r.to_path === to);
          if (!row) {
            if (moves.some((move) => move.from === entry.from && move.to === entry.to)) return;
            throw new BrainError("invalid");
          }
          await settle([row], entry.outcome, locks);
        },
      };
    },
    async recover(requestOwnerId, sourceId) {
      if (requestOwnerId !== ownerId) throw new BrainError("forbidden");
      let query = pending().selectAll();
      if (sourceId !== undefined) query = query.where(sql<boolean>`refs @> ${JSON.stringify([{ source_id: sourceId }])}::jsonb`);
      return reconcile(await query.orderBy("id").execute());
    },
  };
}
