import { useSyncExternalStore } from "react";

/**
 * One-shot "open this folder's page with Share… started" requests (fid-shell's sidebar row Share…, ENG-767). Kept in
 * memory rather than in the tab ref, so a restored or reopened tab never starts Share again. Bounded: at most
 * MAX_REQUESTS pending (oldest dropped), each expiring after REQUEST_TTL_MS if no page takes it.
 */
const MAX_REQUESTS = 8;
const REQUEST_TTL_MS = 60_000;
const pending = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function key(computerId: string, path: string): string {
  return `${computerId}\n${path}`;
}

function evictExpired(now: number): void {
  for (const [entry, expiresAt] of pending) if (expiresAt < now) pending.delete(entry);
}

export function requestFolderShare(computerId: string, path: string, now = Date.now()): void {
  evictExpired(now);
  const entry = key(computerId, path);
  pending.delete(entry);
  while (pending.size >= MAX_REQUESTS) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
  pending.set(entry, now + REQUEST_TTL_MS);
  version += 1;
  for (const listener of listeners) listener();
}

/** Takes (and clears) a live request for this folder. */
export function takeFolderShareRequest(computerId: string, path: string, now = Date.now()): boolean {
  const entry = key(computerId, path);
  const expiresAt = pending.get(entry);
  pending.delete(entry);
  return expiresAt !== undefined && expiresAt >= now;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Changes whenever a request is made, so an already-open page can take one addressed to it. */
export function useFolderShareRequestVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}
