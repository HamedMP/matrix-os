import { useEffect, useMemo, useSyncExternalStore } from "react";
import { isStudioPrFactsFolder, STUDIO_PR_FACTS_MAX_FOLDERS, StudioPrFactsResponseSchema, type StudioPrFact } from "@matrix-os/contracts/studio";

/** An item's PR on its computer, with the folder's branch. */
export interface StudioPrFactView extends StudioPrFact { branch: string }

/**
 * The host's way to ask a computer's gateway (POST /api/studio/source-control/pr-facts); raw JSON, validated here.
 * Null when the host cannot reach that computer's git routes (This computer, SSH, another computer on Web).
 */
export type StudioPrFactsLoader = (computerId: string, folders: readonly string[]) => Promise<unknown> | null;

const TTL_MS = 60_000;
const MAX_CACHE = 512;
/** Folders one hook asks about; more are answered with no PR. */
const MAX_FOLDERS_PER_HOOK = 256;
const MAX_LISTENERS = 128;

let loader: StudioPrFactsLoader | null = null;
const cache = new Map<string, { at: number; fact: StudioPrFactView | null }>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
/** What renders read: a fresh copy after each change, so a memo keyed on it really sees the change. */
let snapshot: ReadonlyMap<string, { at: number; fact: StudioPrFactView | null }> = new Map();

const keyOf = (computerId: string, folder: string) => `${computerId}\n${folder}`;

function bump(): void {
  snapshot = new Map(cache);
  for (const listener of [...listeners]) listener();
}

function remember(key: string, fact: StudioPrFactView | null, at: number): void {
  cache.delete(key);
  cache.set(key, { at, fact });
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Both hosts set this from their Source control registration. */
export function setStudioPrFactsLoader(next: StudioPrFactsLoader | null | undefined): void {
  loader = next ?? null;
  bump();
}

/** Asks for the folders whose answer is missing or a minute old, in batches; failures read as no PR until the next minute. */
async function refresh(computerId: string, folders: readonly string[]): Promise<void> {
  const now = Date.now();
  const due = folders.filter((folder) => {
    const key = keyOf(computerId, folder);
    const hit = cache.get(key);
    return !pending.has(key) && !(hit && now - hit.at < TTL_MS);
  });
  if (due.length === 0 || !loader) return;
  const load = loader;
  for (let start = 0; start < due.length; start += STUDIO_PR_FACTS_MAX_FOLDERS) {
    const batch = due.slice(start, start + STUDIO_PR_FACTS_MAX_FOLDERS);
    const request = load(computerId, batch);
    if (!request) {
      for (const folder of batch) remember(keyOf(computerId, folder), null, now);
      continue;
    }
    for (const folder of batch) pending.add(keyOf(computerId, folder));
    try {
      const parsed = StudioPrFactsResponseSchema.safeParse(await request);
      if (!parsed.success) console.warn("[source-control] PR facts answer off contract");
      const byFolder = new Map(parsed.success ? parsed.data.facts.map((entry) => [entry.folder, entry]) : []);
      for (const folder of batch) {
        const entry = byFolder.get(folder);
        remember(keyOf(computerId, folder), entry?.pr && entry.branch ? { ...entry.pr, branch: entry.branch } : null, Date.now());
      }
    } catch (error: unknown) {
      console.warn("[source-control] PR facts unavailable", error instanceof Error ? error.name : typeof error);
      for (const folder of batch) remember(keyOf(computerId, folder), null, Date.now());
    } finally {
      for (const folder of batch) pending.delete(keyOf(computerId, folder));
    }
  }
  bump();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size >= MAX_LISTENERS) {
    const oldest = listeners.values().next().value;
    if (oldest) listeners.delete(oldest);
    console.warn("[source-control] PR facts subscribers past the cap; dropped the oldest");
  }
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * The sidebar / Inbox Review shelf's `pr` fact (t14m): each folder's PR on the computer (home-relative as items
 * carry them, or absolute; a subfolder of a repo is fine; keyed by the folder as passed), from one batched gateway call, shared by every caller and refreshed each minute
 * while mounted so a merge auto-settles. A folder reads null while loading, with no PR, or when gh is not signed in.
 */
export function useStudioPrFacts(computerId: string | null, folders: readonly string[]): ReadonlyMap<string, StudioPrFactView | null> {
  // Home-relative (as items carry them) or absolute; a folder with ".." is never asked about.
  const valid = [...new Set(folders.filter(isStudioPrFactsFolder))].sort().slice(0, MAX_FOLDERS_PER_HOOK);
  const wanted = valid.length > 0 ? JSON.stringify(valid) : "";
  const facts = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
  useEffect(() => {
    if (!computerId || !wanted) return;
    const list = JSON.parse(wanted) as string[];
    void refresh(computerId, list);
    const timer = setInterval(() => { void refresh(computerId, list); }, TTL_MS);
    return () => clearInterval(timer);
  }, [computerId, wanted]);
  return useMemo(() => {
    const result = new Map<string, StudioPrFactView | null>();
    if (!computerId || !wanted) return result;
    for (const folder of JSON.parse(wanted) as string[]) result.set(folder, facts.get(keyOf(computerId, folder))?.fact ?? null);
    return result;
  }, [computerId, wanted, facts]);
}

/** Tests only. */
export function resetStudioPrFactsForTests(): void {
  loader = null;
  cache.clear();
  pending.clear();
  bump();
}
