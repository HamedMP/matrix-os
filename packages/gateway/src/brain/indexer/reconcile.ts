import { BRAIN_NOTE_MAX_BYTES } from "@matrix-os/contracts/brain";
import { BrainError } from "../errors.js";
import { noteEtag, type VaultService } from "../vault-service.js";
import { readVaultFile, resolveVaultPath, type VaultFileRead } from "../path-policy.js";
import type { VaultIndex } from "./vault-index.js";

const BATCH = 200;

type IndexFromDiskResult = "indexed" | "unchanged" | "removed" | "fenced";

/**
 * Indexes one file from disk (or removes it from the index when it is gone). Idempotent. The file
 * is looked at here, right before the index is written, never taken from an earlier listing: a row
 * is removed only when the file is missing, is a link, or is not a note at this moment.
 */
export async function indexFromDisk(
  homePath: string, index: VaultIndex, path: string, canLearn: () => boolean | Promise<boolean> = () => true,
): Promise<IndexFromDiskResult> {
  const remove = async (): Promise<"removed" | "unchanged"> => ((await index.removeNote(path)) ? "removed" : "unchanged");
  const learn = await canLearn();
  let absolute: string;
  let file: VaultFileRead | null;
  try {
    absolute = await resolveVaultPath(homePath, path, "note");
    // No-follow, bounded read through one handle; a file over the cap is not read at all.
    file = await readVaultFile(homePath, absolute, learn ? BRAIN_NOTE_MAX_BYTES : 0);
  } catch (error: unknown) {
    if (error instanceof Error && error.name === "BrainError") return remove();
    throw error;
  }
  if (!file) return remove();
  if (!learn) return "fenced";
  // Files over the cap are indexed by title only.
  const bytes = file.bytes ?? Buffer.alloc(0);
  const sampled = file.info;
  return index.indexNote(path, bytes.toString("utf8"), noteEtag(bytes), sampled.mtime, async () => {
    // The disk read preceded the index transaction. A complete move (or a rollback)
    // can fit in that gap. Recheck the opened file while settlement shares our DB lock.
    try {
      const current = (await readVaultFile(homePath, absolute, 0))?.info;
      if (!current || current.dev !== sampled.dev || current.ino !== sampled.ino || current.size !== sampled.size ||
          current.birthtimeMs !== sampled.birthtimeMs || current.ctimeMs !== sampled.ctimeMs || current.mtimeMs !== sampled.mtimeMs) return false;
    } catch (error: unknown) {
      if (error instanceof BrainError && error.code === "invalid") return false;
      throw error;
    }
    return canLearn();
  });
}

/** Full reconcile: disk is the truth. Runs in batches of 200 and yields between them. */
/** `shouldStop` is checked before every file (pause, ingest kill); a stopped reconcile removes nothing. */
export async function reconcileVault(homePath: string, vault: VaultService, index: VaultIndex, shouldStop: () => boolean = () => false): Promise<{ indexed: number; removed: number; truncated: boolean; stopped: boolean }> {
  const { paths, truncated } = await vault.walkNotes();
  const indexed = await index.indexedHashes();
  let changed = 0;
  let removed = 0;
  for (let i = 0; i < paths.length; i += BATCH) {
    for (const path of paths.slice(i, i + BATCH)) {
      if (shouldStop()) return { indexed: changed, removed: 0, truncated, stopped: true };
      indexed.delete(path);
      if ((await indexFromDisk(homePath, index, path, () => !shouldStop())) === "indexed") changed++;
    }
    await new Promise((done) => setImmediate(done));
  }
  if (!truncated && !shouldStop()) removed = await index.removeNotes([...indexed.keys()], shouldStop);
  return { indexed: changed, removed, truncated, stopped: false };
}
