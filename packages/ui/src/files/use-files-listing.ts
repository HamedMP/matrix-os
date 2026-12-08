"use client";

import { useEffect, useState } from "react";
import type { FileEntry } from "@matrix-os/contracts";
import { FilesProviderError, type FilesErrorCode, type FilesProvider } from "./files-provider";
import { sortFileEntries } from "./file-presentation";

/** Show a skeleton only after this long, so a fast folder never flashes one (quality bar §8). */
export const FILES_SKELETON_DELAY_MS = 150;
/** At most this many entries load into one listing; the rest say so. */
export const FILES_LISTING_CAP = 10_000;
const CACHE_LIMIT = 64;

/** Last good listing per computer and folder, for offline rows (F-13). Bounded LRU. */
const listingCache = new Map<string, FileEntry[]>();
/** The signed-in account the cache belongs to; computer ids such as `computer:primary` repeat across accounts. */
let cacheScope: string | null = null;

/**
 * Hosts call this with the signed-in account (and its auth generation) before
 * rendering Files. A different scope empties the cache, so one account never
 * sees another account's cached filenames.
 */
export function setFilesListingScope(scope: string): void {
  if (scope === cacheScope) return;
  cacheScope = scope;
  listingCache.clear();
}

function cacheKey(computerId: string, path: string): string {
  return `${cacheScope ?? ""}\u0000${computerId}\u0000${path}`;
}

function remember(key: string, entries: FileEntry[]): void {
  listingCache.delete(key);
  listingCache.set(key, entries);
  while (listingCache.size > CACHE_LIMIT) {
    const oldest = listingCache.keys().next().value;
    if (oldest === undefined) break;
    listingCache.delete(oldest);
  }
}

export function cachedFilesListing(computerId: string, path: string): FileEntry[] | null {
  return listingCache.get(cacheKey(computerId, path)) ?? null;
}

export function clearFilesListingCacheForTests(): void {
  listingCache.clear();
  cacheScope = null;
}

export type FilesListingState =
  | { status: "loading"; showSkeleton: boolean; entries: FileEntry[] }
  | { status: "ready"; entries: FileEntry[]; truncated: boolean }
  | { status: "error"; code: FilesErrorCode; cached: FileEntry[] | null };

/**
 * Loads one folder, page by page (500 at a time), up to 10k entries. A computer
 * that cannot be reached keeps its last good rows for an offline, dimmed view.
 */
export function useFilesListing(
  computerId: string,
  provider: FilesProvider | null,
  path: string,
  reloadKey = 0,
): FilesListingState {
  const [state, setState] = useState<FilesListingState>({ status: "loading", showSkeleton: false, entries: [] });

  useEffect(() => {
    if (!provider) return;
    const controller = new AbortController();
    const key = cacheKey(computerId, path);
    setState({ status: "loading", showSkeleton: false, entries: [] });
    const skeleton = setTimeout(() => {
      setState((current) => current.status === "loading" ? { ...current, showSkeleton: true } : current);
    }, FILES_SKELETON_DELAY_MS);
    void (async () => {
      const collected: FileEntry[] = [];
      let cursor: string | undefined;
      try {
        do {
          const page = await provider.list(path, { cursor, signal: controller.signal });
          collected.push(...page.entries);
          cursor = page.nextCursor ?? undefined;
          if (controller.signal.aborted) return;
          if (cursor && collected.length < FILES_LISTING_CAP) {
            // Paint the first pages while the rest stream in.
            const partial = sortFileEntries(collected);
            setState({ status: "loading", showSkeleton: false, entries: partial });
          }
        } while (cursor && collected.length < FILES_LISTING_CAP);
        clearTimeout(skeleton);
        const entries = sortFileEntries(collected.slice(0, FILES_LISTING_CAP));
        remember(key, entries);
        setState({ status: "ready", entries, truncated: Boolean(cursor) || collected.length > FILES_LISTING_CAP });
      } catch (error: unknown) {
        clearTimeout(skeleton);
        if (controller.signal.aborted) return;
        const code = error instanceof FilesProviderError ? error.code : "unavailable";
        if (!(error instanceof FilesProviderError)) {
          console.warn("[files] Listing failed:", error instanceof Error ? error.name : "UnknownError");
        }
        setState({ status: "error", code, cached: listingCache.get(key) ?? null });
      }
    })();
    return () => {
      clearTimeout(skeleton);
      controller.abort();
    };
  }, [computerId, path, provider, reloadKey]);

  return state;
}
