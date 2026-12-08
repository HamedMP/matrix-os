import type { FileEntry } from "@matrix-os/contracts";
import { joinFilePath, parentFilePath } from "./file-presentation";
import { FilesProviderError, listWholeFolder, type FileRevision, type FilesComputer, type FilesTrashReceipt } from "./files-provider";

/**
 * F-9 / F-10 copy and move between computers, relayed through this client
 * (spec 2787 B5, relay mode). Each file is read from the source computer and
 * written to the destination; folders are walked and recreated.
 *
 * A move only ever trashes what it copied. The walk sees what a folder listing
 * shows, which leaves out hidden files and symlinks, so a source folder is never
 * trashed. After every entry arrived, each copied file is trashed on its own
 * with the SHA-256 of the bytes that were written to the destination: the source
 * computer compares and trashes in one step, and keeps a file that holds
 * anything else. Folders, and anything in them the walk did not see, stay.
 */
// swarm-stub: `files.transfer` / `files.job` (gateway-to-gateway tickets, Range resume) from B5's server half.

export const RELAY_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const RELAY_MAX_ENTRIES = 10_000;

export type ConflictAction = "skip" | "keep_both" | "replace";
export interface ConflictQuestion {
  path: string;
  name: string;
  remaining: number;
}
export interface ConflictAnswer {
  action: ConflictAction;
  applyToAll: boolean;
}

export interface TransferProgress {
  doneEntries: number;
  totalEntries: number;
  doneBytes: number;
  totalBytes: number;
  current: string | null;
  startedAt: number;
}

export interface TransferResult {
  status: "done" | "cancelled" | "failed";
  copied: number;
  skipped: number;
  failed: Array<{ path: string; reason: "too_large" | "unavailable" | "no_access" | "offline" | "not_found" | "name_taken" }>;
  /** True when a move left nothing of the selection on the source computer. */
  sourceRemoved: boolean;
  /** A move kept some source files because they changed while copying. */
  sourceChanged?: boolean;
  /** Set once a move reached its removal step: copied files moved to the source computer's Trash. */
  sourceFilesRemoved?: number;
  /** Copied files a move left in place: they changed after being planned, or could not be checked or trashed. */
  sourceFilesKept?: number;
  /** Source folders a move left in place (always all of them: they may hold entries the copy never saw). */
  sourceFoldersKept?: number;
  /** What Undo needs to put back each source file a move trashed (`mutate.restore` on the source computer). */
  sourceTrashReceipts?: Array<{ path: string; receipt: FilesTrashReceipt }>;
}

interface PlannedFile { from: string; to: string; size: number; modified: string | undefined }
type SourceState = { size: number; modified: string | undefined } | null;

/** A parent folder is read whole while looking one entry up; past this many entries it counts as unreadable. */
const LOOKUP_MAX_ENTRIES = 50_000;

/**
 * Reads a source file's current size and modified time: `stat` where the
 * computer has it, else its parent folder's listing (kept for the next file in
 * the same folder). Null when it is gone or no longer a file.
 */
function sourceReader(source: FilesComputer, signal: AbortSignal): (path: string) => Promise<SourceState> {
  const provider = source.provider!;
  let listed: { folder: string; files: Map<string, SourceState> } | null = null;
  return async (path) => {
    if (provider.stat) {
      const entry = await provider.stat(path, signal);
      return entry?.type === "file" ? { size: entry.size ?? 0, modified: entry.modified } : null;
    }
    const folder = parentFilePath(path);
    if (listed?.folder !== folder) {
      const listing = await listWholeFolder(provider, folder, { max: LOOKUP_MAX_ENTRIES, signal });
      if (listing.truncated) throw new FilesProviderError("unavailable");
      const files = new Map<string, SourceState>();
      for (const entry of listing.entries) if (entry.type === "file") files.set(entry.name, { size: entry.size ?? 0, modified: entry.modified });
      listed = { folder, files };
    }
    return listed.files.get(path.split("/").at(-1) ?? "") ?? null;
  };
}

function keepBothName(name: string, attempt: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${attempt})${name.slice(dot)}` : `${name} (${attempt})`;
}

async function plan(source: FilesComputer, entries: Array<{ path: string; entry: FileEntry }>, destFolder: string, move: boolean, signal: AbortSignal) {
  const files: PlannedFile[] = [];
  const folders: string[] = [];
  const queue: Array<{ from: string; to: string; entry: FileEntry }> = [];
  // The selection comes from a listing the window may have loaded a while ago; a move checks files against the source as it is now.
  const current = move ? sourceReader(source, signal) : null;
  for (const { path, entry } of entries) {
    const now = current && entry.type === "file" ? await current(path) : null;
    queue.push({ from: path, to: joinFilePath(destFolder, entry.name), entry: now ? { ...entry, size: now.size, modified: now.modified } : entry });
  }
  while (queue.length > 0) {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    const next = queue.shift()!;
    if (next.entry.type === "file") {
      files.push({ from: next.from, to: next.to, size: next.entry.size ?? 0, modified: next.entry.modified });
    } else {
      folders.push(next.to);
      // The cap holds while listing, so a huge folder fails fast instead of queueing everything first.
      const room = RELAY_MAX_ENTRIES - (files.length + folders.length + queue.length);
      if (room < 0) throw new FilesProviderError("unavailable");
      const listing = await listWholeFolder(source.provider!, next.from, { max: room + 1, signal });
      if (listing.truncated || listing.entries.length > room) throw new FilesProviderError("unavailable");
      for (const child of listing.entries) queue.push({ from: joinFilePath(next.from, child.name), to: joinFilePath(next.to, child.name), entry: child });
    }
    if (files.length + folders.length > RELAY_MAX_ENTRIES) throw new FilesProviderError("unavailable");
  }
  return { files, folders };
}

/** The revision of a copied file: what the destination now holds. Null where the page cannot hash (no Web Crypto). */
async function revisionOf(data: Blob): Promise<FileRevision | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = new Uint8Array(await subtle.digest("SHA-256", await data.arrayBuffer()));
  return { size: data.size, sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") };
}

type SourceReceipt = { path: string; receipt: FilesTrashReceipt };

/** A UUID for one conditional trash. `randomUUID` needs a secure context; hashing already required Web Crypto. */
function requestKey(): string {
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The removal half of a move: trashes each copied file on its own, and only
 * through the source computer's conditional trash, which removes the file if
 * it still holds the copied bytes. A file with no copied revision, or a
 * computer without the conditional trash, keeps its source.
 */
async function removeCopied(source: FilesComputer, files: PlannedFile[], copied: ReadonlyMap<string, FileRevision>, signal: AbortSignal): Promise<{ receipts: SourceReceipt[]; kept: number; cancelled: boolean }> {
  const mutate = source.provider!.mutate!;
  const receipts: SourceReceipt[] = [];
  for (const file of files) {
    if (signal.aborted) return { receipts, kept: files.length - receipts.length, cancelled: true };
    const revision = copied.get(file.from);
    const trash = mutate.trashIfUnchanged;
    if (!revision || !trash) continue;
    // One key per file: a repeat with it gets the receipt of a trash that already happened.
    const key = requestKey();
    try {
      let outcome: FilesTrashReceipt | "changed";
      try {
        outcome = await trash(file.from, revision, signal, { key });
      } catch (error: unknown) {
        // The computer may have trashed the file and only the answer was lost. Ask once more with
        // the same key. After a cancel the repeat only asks for the receipt: it must not trash.
        const lostAnswer = signal.aborted || (error instanceof FilesProviderError && error.code === "offline");
        if (!lostAnswer) throw error;
        outcome = await trash(file.from, revision, undefined, { key, recoverOnly: signal.aborted });
      }
      if (outcome !== "changed") receipts.push({ path: file.from, receipt: outcome });
    } catch (error: unknown) {
      if (!signal.aborted && !(error instanceof FilesProviderError)) throw error;
      console.warn("[files] A moved file stayed on its source:", error instanceof FilesProviderError ? error.code : "cancelled");
    }
    if (signal.aborted) return { receipts, kept: files.length - receipts.length, cancelled: true };
  }
  return { receipts, kept: files.length - receipts.length, cancelled: false };
}

export async function relayTransfer(options: {
  source: FilesComputer;
  dest: FilesComputer;
  entries: Array<{ path: string; entry: FileEntry }>;
  destFolder: string;
  move: boolean;
  signal: AbortSignal;
  onProgress: (progress: TransferProgress) => void;
  onConflict: (question: ConflictQuestion) => Promise<ConflictAnswer>;
  now?: () => number;
}): Promise<TransferResult> {
  const { source, dest, signal } = options;
  const read = source.provider?.read;
  const destMutate = dest.provider?.mutate;
  if (!read || !destMutate) return { status: "failed", copied: 0, skipped: 0, failed: [], sourceRemoved: false };
  const now = options.now ?? Date.now;
  const result: TransferResult = { status: "done", copied: 0, skipped: 0, failed: [], sourceRemoved: false };
  let rememberedAnswer: ConflictAction | null = null;
  // The revision written to the destination for each copied file; a move trashes a source only against it.
  const copied = new Map<string, FileRevision>();
  try {
    const { files, folders } = await plan(source, options.entries, options.destFolder, options.move, signal);
    const progress: TransferProgress = {
      doneEntries: 0, totalEntries: files.length, doneBytes: 0,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0), current: null, startedAt: now(),
    };
    options.onProgress({ ...progress });
    // `mkdir` already succeeds for an existing folder, so any error here is real:
    // an empty folder that can't be made would otherwise vanish silently on a move.
    for (const folder of options.destFolder ? [options.destFolder, ...folders] : folders) {
      // Cancel and the transfer kill switch stop every write, folders included.
      if (signal.aborted) return { ...result, status: "cancelled" };
      try {
        await destMutate.mkdir(folder, { signal, transfer: true });
      } catch (error: unknown) {
        if (!(error instanceof FilesProviderError)) throw error;
        result.failed.push({ path: folder, reason: error.code === "no_access" || error.code === "offline" || error.code === "not_found" ? error.code : "unavailable" });
      }
    }
    for (const [index, file] of files.entries()) {
      if (signal.aborted) return { ...result, status: "cancelled" };
      progress.current = file.from;
      options.onProgress({ ...progress });
      if (file.size > RELAY_MAX_FILE_BYTES) {
        result.failed.push({ path: file.from, reason: "too_large" });
      } else {
        try {
          const data = await read(file.from, RELAY_MAX_FILE_BYTES + 1, signal);
          if (data.size > RELAY_MAX_FILE_BYTES) throw new FilesProviderError("unavailable");
          let target = file.to;
          let outcome = await destMutate.write(target, data, { replace: false, signal, transfer: true });
          if (outcome === "exists") {
            const answer = rememberedAnswer ?? await (async () => {
              const reply = await options.onConflict({ path: target, name: target.split("/").at(-1) ?? target, remaining: files.length - index });
              if (reply.applyToAll) rememberedAnswer = reply.action;
              return reply.action;
            })();
            if (answer === "skip") {
              result.skipped += 1;
              outcome = "exists";
            } else if (answer === "replace") {
              outcome = await destMutate.write(target, data, { replace: true, signal, transfer: true });
            } else {
              for (let attempt = 2; attempt < 100 && outcome === "exists"; attempt += 1) {
                target = joinFilePath(parentFilePath(file.to), keepBothName(file.to.split("/").at(-1)!, attempt));
                outcome = await destMutate.write(target, data, { replace: false, signal, transfer: true });
              }
              // Every numbered name is taken: this file was not copied, so a move must keep its source.
              if (outcome === "exists") result.failed.push({ path: file.from, reason: "name_taken" });
            }
          }
          if (outcome === "written") {
            result.copied += 1;
            const revision = options.move ? await revisionOf(data) : null;
            if (revision) copied.set(file.from, revision);
          }
        } catch (error: unknown) {
          if (signal.aborted) return { ...result, status: "cancelled" };
          const reason = error instanceof FilesProviderError ? error.code : "unavailable";
          if (!(error instanceof FilesProviderError)) console.warn("[files] Transfer entry failed:", error instanceof Error ? error.name : "UnknownError");
          result.failed.push({ path: file.from, reason });
        }
      }
      progress.doneEntries += 1;
      progress.doneBytes += file.size;
      options.onProgress({ ...progress });
    }
    if (options.move && result.failed.length === 0 && result.skipped === 0 && source.provider?.mutate) {
      const { receipts, kept, cancelled } = await removeCopied(source, files, copied, signal);
      result.sourceFilesRemoved = receipts.length;
      result.sourceTrashReceipts = receipts;
      result.sourceFilesKept = kept;
      result.sourceFoldersKept = folders.length;
      result.sourceChanged = kept > 0;
      result.sourceRemoved = kept === 0 && folders.length === 0;
      if (cancelled) return { ...result, status: "cancelled" };
    }
    return { ...result, status: result.failed.length > 0 ? "failed" : "done" };
  } catch (error: unknown) {
    if (signal.aborted) return { ...result, status: "cancelled" };
    console.warn("[files] Transfer failed:", error instanceof Error ? error.name : "UnknownError");
    return { ...result, status: "failed" };
  }
}

/** "1.2 MB of 4 MB · about 12 s left" (F-9 progress line). */
export function transferEta(progress: TransferProgress, now: number): number | null {
  const elapsed = (now - progress.startedAt) / 1000;
  if (progress.doneBytes <= 0 || elapsed <= 0) return null;
  const rate = progress.doneBytes / elapsed;
  return Math.max(0, Math.round((progress.totalBytes - progress.doneBytes) / rate));
}
