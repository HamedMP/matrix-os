import { recoverBatchRenames } from "../file-jobs/batch-rename.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import type { BrainFileMovesSource } from "./brain-file-moves.js";

/**
 * On gateway start (D55): rolls back an interrupted batch rename, then lets Brain reconcile its
 * recorded moves with the disk under the owner-file guard. Brain may have started first and seen a
 * staging name, which is inconclusive until Files restores it.
 */
export async function recoverInterruptedFileMoves(
  home: string,
  ownerId: string | undefined,
  source: BrainFileMovesSource,
): Promise<{ rolledBack: boolean; brainPending: number }> {
  const rolledBack = await recoverBatchRenames(home);
  // Brain's intents are owner-scoped; without a single owner there is nothing it can reconcile here.
  if (!ownerId) return { rolledBack, brainPending: 0 };
  const port = await source();
  if (!port?.recover) return { rolledBack, brainPending: 0 };
  const { pending } = await withOwnerFileMutation(home, () => port.recover!(ownerId));
  return { rolledBack, brainPending: pending };
}
