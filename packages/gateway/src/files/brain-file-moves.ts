import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import { withOwnerFilePublishLock } from "../owner-file-mutations.js";
import { renameWithinHomeWithoutReplacing } from "../rename-no-replace.js";
import type { StudioV2Port } from "../server/studio-v2-startup.js";
import type { FileMove } from "./files-moved.js";

type BrainMovePlan =
  | { kind: "untracked" }
  | { kind: "blocked" }
  | { kind: "tracked"; commit(): Promise<void> };

export interface BrainFileMovesPort {
  /** Called with validated home-relative paths under the owner-file mutation guard. */
  prepare(ownerId: string, moves: readonly FileMove[]): Promise<BrainMovePlan>;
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

export type PrepareBrainFileMoves = (moves: readonly FileMove[]) => Promise<BrainMovePlan>;

export function prepareBrainFileMoves(source: BrainFileMovesSource, ownerId: string | undefined): PrepareBrainFileMoves {
  return async (moves) => {
    const port = await source();
    if (!port) return { kind: "untracked" };
    if (!ownerId) throw new Error("Missing file owner");
    return port.prepare(ownerId, moves);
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
  return withOwnerFilePublishLock(home, first!, (firstLock) =>
    withOwnerFilePublishLock(home, second!, async (secondLock) => {
      const identity = await lstat(join(home, move.from), { bigint: true });
      if (identity.isSymbolicLink()) return { ok: false, error: "Invalid path", status: 400 };
      const plan = await prepare([move]);
      if (plan.kind === "blocked" || (plan.kind === "tracked" && !inBrainVault(move.to))) {
        return { ok: false, error: "Brain content cannot be moved here", status: 409 };
      }

      const assertHeld = async () => {
        await firstLock.assertHeld();
        await secondLock.assertHeld();
      };
      await assertHeld();
      const outcome = await renameWithinHomeWithoutReplacing(home, move.from, move.to, identity, true);
      if (outcome === "occupied") return { ok: false, error: "Destination already exists", status: 409 };
      if (outcome === "missing" || outcome === "changed") return { ok: false, error: "Source changed", status: 409 };
      if (outcome === "unsupported") return { ok: false, error: "File service unavailable", status: 503 };

      if (plan.kind === "tracked") {
        try {
          await plan.commit();
        } catch (error: unknown) {
          await assertHeld();
          const restored = await renameWithinHomeWithoutReplacing(home, move.to, move.from, identity);
          if (restored !== "renamed") {
            // A writer outside the owner-file guard can occupy the old path.
            // Keep both entries and fail the request; never overwrite either.
            console.error("[files] Brain rename rollback could not restore the original location", restored);
          }
          throw error;
        }
      }
      return { ok: true };
    }));
}
