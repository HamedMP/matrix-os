import { BRAIN_NOTE_MAX_BYTES } from "@matrix-os/contracts/brain";
import { BrainError } from "../errors.js";
import { noteEtag, type VaultService } from "../vault-service.js";
import { readVaultFile, resolveVaultPath, type VaultFileRead } from "../path-policy.js";
import type { IndexWriteFence, VaultIndex } from "./vault-index.js";

const BATCH = 200;

export type IndexFromDiskResult = "indexed" | "unchanged" | "removed" | "over_limit" | "fenced";

/**
 * Indexes one file from disk (or removes it from the index when it is gone). Idempotent. The file
 * is looked at here, right before the index is written, never taken from an earlier listing: a row
 * is removed only when the file is missing, is a link, or is not a note at this moment.
 *
 * `fence` is asked right before the index write commits; when it refuses, nothing is written.
 */
export async function indexFromDisk(homePath: string, index: VaultIndex, path: string, fence?: IndexWriteFence, learn = true): Promise<IndexFromDiskResult> {
  const remove = async (): Promise<"removed" | "unchanged"> => ((await index.removeNote(path)) ? "removed" : "unchanged");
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
    return fence ? fence() : true;
  });
}

/**
 * Full reconcile: disk is the truth. Runs in batches of 200 and yields between them.
 *
 * Every file goes through `indexOne`. Startup passes its per-path index queue, the one save hooks
 * and the watcher use, so a reconcile step for a path never interleaves with a save of that path.
 * Rows whose file was not in the listing are not removed on the word of that (by then stale)
 * listing: each goes through `indexOne` as well, which checks the file on disk first, so a note
 * saved while the reconcile ran is kept.
 *
 * `shouldStop` is checked before every file (pause, ingest kill, Brain flag); a stopped reconcile does nothing more.
 */
export async function reconcileVault(
  homePath: string, vault: VaultService, index: VaultIndex, shouldStop: () => boolean | Promise<boolean> = () => false,
  indexOne: (path: string) => Promise<IndexFromDiskResult | null> = (path) => indexFromDisk(homePath, index, path),
): Promise<{ indexed: number; removed: number; truncated: boolean; stopped: boolean }> {
  const { paths, truncated } = await vault.walkNotes();
  const indexed = await index.indexedHashes();
  let changed = 0;
  let removed = 0;
  const visit = async (batch: readonly string[]): Promise<boolean> => {
    for (const path of batch) {
      if (await shouldStop()) return false;
      const result = await indexOne(path);
      if (result === "indexed") changed++;
      else if (result === "removed") removed++;
    }
    await new Promise((done) => setImmediate(done));
    return true;
  };
  const stopped = () => ({ indexed: changed, removed, truncated, stopped: true });
  for (let i = 0; i < paths.length; i += BATCH) {
    const batch = paths.slice(i, i + BATCH);
    for (const path of batch) indexed.delete(path);
    if (!(await visit(batch))) return stopped();
  }
  // A truncated listing says nothing about the files it left out, so nothing is removed then.
  if (!truncated) {
    const leftover = [...indexed.keys()];
    for (let i = 0; i < leftover.length; i += BATCH) {
      if (!(await visit(leftover.slice(i, i + BATCH)))) return stopped();
    }
  }
  return { indexed: changed, removed, truncated, stopped: false };
}
