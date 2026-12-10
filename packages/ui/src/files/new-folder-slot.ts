import { useEffect, useSyncExternalStore } from "react";
import type { FilesProjectRef } from "./files-provider";
import type { FilesExplorerRequest } from "./use-new-folder-request";

/**
 * Studio's New… › New folder (Figma L7.1) hands its target to the Files that opens next: one value and a
 * bounded listener set. The Files mount claims it once; an unclaimed request expires, so a later visit to
 * Files never creates a folder by surprise.
 */
const UNCLAIMED_MS = 10_000;
const MAX_LISTENERS = 32;
let pending: FilesExplorerRequest | null = null;
let expiry: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };

function clear(request: FilesExplorerRequest): void {
  if (pending !== request) return;
  pending = null;
  if (expiry) clearTimeout(expiry);
  expiry = null;
  emit();
}

/** Asks the next Files to create a folder in this project's folder on that computer (home without one). */
export function requestFilesNewFolder(target: { computerId: string; project: FilesProjectRef | null }): void {
  const request: FilesExplorerRequest = { location: { computerId: target.computerId, path: "" }, project: target.project, action: "new-folder" };
  pending = request;
  if (expiry) clearTimeout(expiry);
  expiry = setTimeout(() => clear(request), UNCLAIMED_MS);
  emit();
}

/** The New folder request for this Files mount, claimed once (pass `enabled` false for a background window). */
export function useFilesNewFolderRequest(enabled = true): FilesExplorerRequest | null {
  const request = useSyncExternalStore(
    (listener) => {
      if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => pending,
    () => null,
  );
  const claimed = enabled ? request : null;
  useEffect(() => { if (claimed) clear(claimed); }, [claimed]);
  return claimed;
}
