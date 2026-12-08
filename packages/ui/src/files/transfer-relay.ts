import type { FileEntry } from "@matrix-os/contracts";
import { joinFilePath, parentFilePath } from "./file-presentation";
import { FilesProviderError, type FilesComputer } from "./files-provider";

/**
 * F-9 / F-10 copy and move between computers, relayed through this client
 * (spec 2787 B5, relay mode). Each file is read from the source computer and
 * written to the destination; folders are walked and recreated. A move deletes
 * the source only after every entry is confirmed at the destination, so a
 * partial failure leaves the source intact.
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
  failed: Array<{ path: string; reason: "too_large" | "unavailable" | "no_access" | "offline" | "not_found" }>;
  /** True when the move deleted the source entries. */
  sourceRemoved: boolean;
}

interface PlannedFile { from: string; to: string; size: number }

function keepBothName(name: string, attempt: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${attempt})${name.slice(dot)}` : `${name} (${attempt})`;
}

async function plan(source: FilesComputer, entries: Array<{ path: string; entry: FileEntry }>, destFolder: string, signal: AbortSignal) {
  const files: PlannedFile[] = [];
  const folders: string[] = [];
  const queue = entries.map(({ path, entry }) => ({ from: path, to: joinFilePath(destFolder, entry.name), entry }));
  while (queue.length > 0) {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    const next = queue.shift()!;
    if (next.entry.type === "file") {
      files.push({ from: next.from, to: next.to, size: next.entry.size ?? 0 });
    } else {
      folders.push(next.to);
      let cursor: string | undefined;
      do {
        const page = await source.provider!.list(next.from, { cursor, signal });
        for (const child of page.entries) {
          queue.push({ from: joinFilePath(next.from, child.name), to: joinFilePath(next.to, child.name), entry: child });
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }
    if (files.length + folders.length > RELAY_MAX_ENTRIES) throw new FilesProviderError("unavailable");
  }
  return { files, folders };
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
  try {
    const { files, folders } = await plan(source, options.entries, options.destFolder, signal);
    const progress: TransferProgress = {
      doneEntries: 0, totalEntries: files.length, doneBytes: 0,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0), current: null, startedAt: now(),
    };
    options.onProgress({ ...progress });
    if (options.destFolder) await destMutate.mkdir(options.destFolder).catch((error: unknown) => {
      // An existing folder is fine; anything else surfaces on the first write.
      if (!(error instanceof FilesProviderError)) throw error;
    });
    for (const folder of folders) {
      await destMutate.mkdir(folder).catch((error: unknown) => {
        if (!(error instanceof FilesProviderError)) throw error;
      });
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
          let outcome = await destMutate.write(target, data, { replace: false, signal });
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
              outcome = await destMutate.write(target, data, { replace: true, signal });
            } else {
              for (let attempt = 2; attempt < 100 && outcome === "exists"; attempt += 1) {
                target = joinFilePath(parentFilePath(file.to), keepBothName(file.to.split("/").at(-1)!, attempt));
                outcome = await destMutate.write(target, data, { replace: false, signal });
              }
            }
          }
          if (outcome === "written") result.copied += 1;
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
      for (const { path } of options.entries) await source.provider.mutate.trash(path);
      result.sourceRemoved = true;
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
