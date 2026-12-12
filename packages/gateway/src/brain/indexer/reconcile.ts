import { lstat, readFile } from "node:fs/promises";
import { BRAIN_NOTE_MAX_BYTES } from "@matrix-os/contracts/brain";
import { noteEtag, type VaultService } from "../vault-service.js";
import { resolveVaultPath } from "../path-policy.js";
import type { VaultIndex } from "./vault-index.js";

const BATCH = 200;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

/** Indexes one file from disk (or removes it from the index when it is gone). Idempotent. */
export async function indexFromDisk(homePath: string, index: VaultIndex, path: string): Promise<"indexed" | "unchanged" | "removed"> {
  let absolute: string;
  try {
    absolute = await resolveVaultPath(homePath, path, "note");
  } catch (error: unknown) {
    if (error instanceof Error && error.name === "BrainError") { await index.removeNote(path); return "removed"; }
    throw error;
  }
  try {
    const info = await lstat(absolute);
    if (!info.isFile()) { await index.removeNote(path); return "removed"; }
    // Files over the cap are indexed by title only.
    const bytes = info.size > BRAIN_NOTE_MAX_BYTES ? Buffer.alloc(0) : await readFile(absolute);
    const changed = await index.upsertNote(path, bytes.toString("utf8"), noteEtag(bytes), info.mtime);
    return changed ? "indexed" : "unchanged";
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT") { await index.removeNote(path); return "removed"; }
    throw error;
  }
}

/** Full reconcile: disk is the truth. Runs in batches of 200 and yields between them. */
/** `shouldStop` is checked before every file (pause, ingest kill); a stopped reconcile removes nothing. */
export async function reconcileVault(homePath: string, vault: VaultService, index: VaultIndex, shouldStop: () => boolean | Promise<boolean> = () => false): Promise<{ indexed: number; removed: number; truncated: boolean; stopped: boolean }> {
  const { paths, truncated } = await vault.walkNotes();
  if (await shouldStop()) return { indexed: 0, removed: 0, truncated, stopped: true };
  const indexed = await index.indexedHashes();
  let changed = 0;
  let removed = 0;
  for (let i = 0; i < paths.length; i += BATCH) {
    for (const path of paths.slice(i, i + BATCH)) {
      if (await shouldStop()) return { indexed: changed, removed: 0, truncated, stopped: true };
      indexed.delete(path);
      if ((await indexFromDisk(homePath, index, path)) === "indexed") changed++;
    }
    await new Promise((done) => setImmediate(done));
  }
  if (!truncated && !(await shouldStop())) {
    for (const path of indexed.keys()) {
      if (await shouldStop()) break;
      await index.removeNote(path);
      removed++;
    }
  }
  return { indexed: changed, removed, truncated, stopped: false };
}
