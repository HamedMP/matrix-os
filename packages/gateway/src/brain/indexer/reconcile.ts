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
export async function reconcileVault(homePath: string, vault: VaultService, index: VaultIndex): Promise<{ indexed: number; removed: number; truncated: boolean }> {
  const { paths, truncated } = await vault.walkNotes();
  const indexed = await index.indexedHashes();
  let changed = 0;
  let removed = 0;
  for (let i = 0; i < paths.length; i += BATCH) {
    for (const path of paths.slice(i, i + BATCH)) {
      indexed.delete(path);
      if ((await indexFromDisk(homePath, index, path)) === "indexed") changed++;
    }
    await new Promise((done) => setImmediate(done));
  }
  if (!truncated) {
    for (const path of indexed.keys()) { await index.removeNote(path); removed++; }
  }
  return { indexed: changed, removed, truncated };
}
