// ⌘P / ⌘⇧F fan-out (spec 2772 S2, S5): ask every computer at once, 2 s each.
// A computer that times out or fails never blanks the others' results; a newer
// query aborts the older one.
import { useEffect, useMemo, useState } from "react";
import { terminalSearchHeader, type TerminalSearchHit, type TerminalSearchResult } from "@matrix-os/contracts/terminal-search";

export const PER_COMPUTER_TIMEOUT_MS = 2_000;
export const SKELETON_DELAY_MS = 150;
/** Pages read per computer (50 hits each); more pages start only in the first 1.2 s of the 2 s. */
export const MAX_PAGES_PER_COMPUTER = 4;
const PAGE_START_BUDGET_MS = 1_200;

export interface SearchFilters {
  /** ISO time: only terminals active since then (⌘⇧F "Last 24 h"). */
  since?: string;
  agentsOnly?: boolean;
  /** The next page, from a result's `nextCursor`. */
  cursor?: string;
}

export interface SearchComputer {
  /** Address prefix, e.g. `main`. */
  slug: string;
  /** Machine chip label, e.g. "Main computer". */
  label: string;
  search(query: string, signal: AbortSignal, filters?: SearchFilters): Promise<TerminalSearchResult>;
}

export interface FanoutGroup {
  computer: { slug: string; label: string };
  hits: TerminalSearchHit[];
  /** Some terminals could not be read, or more matches remain than were read. */
  partial: boolean;
  /** Set when the computer was unreachable and these hits are its last synced output. */
  lastSeenAt?: string;
}

/** Session-only cache of each computer's last answer per query (spec S5; Web keeps no disk cache). */
export interface FanoutCache {
  get(slug: string, query: string): { result: TerminalSearchResult; at: string } | undefined;
  set(slug: string, query: string, result: TerminalSearchResult, at: string): void;
}

const CACHE_LIMIT = 64;
export function createFanoutCache(): FanoutCache {
  const entries = new Map<string, { result: TerminalSearchResult; at: string }>();
  return {
    get: (slug, query) => entries.get(`${slug}\u0000${query}`),
    set: (slug, query, result, at) => {
      const key = `${slug}\u0000${query}`;
      entries.delete(key);
      entries.set(key, { result, at });
      while (entries.size > CACHE_LIMIT) entries.delete(entries.keys().next().value!);
    },
  };
}

export interface FanoutResult {
  groups: FanoutGroup[];
  matches: number;
  searched: number;
  total: number;
  /** Slugs that timed out or failed. */
  unreachable: string[];
  /** Slugs that answered with incomplete coverage (unreadable terminals or more matches), hits or not. */
  incomplete: string[];
  header: string;
}

/** Follows `nextCursor` while time allows; a later page that fails keeps the pages read, marked partial. */
async function searchPages(
  computer: SearchComputer,
  query: string,
  signal: AbortSignal,
  filters: SearchFilters | undefined,
  race: <T>(work: Promise<T>) => Promise<T>,
): Promise<TerminalSearchResult> {
  const started = Date.now();
  const first = await race(computer.search(query, signal, filters));
  const hits = [...first.hits];
  let result: TerminalSearchResult = { ...first, hits };
  for (let page = 1; page < MAX_PAGES_PER_COMPUTER && result.nextCursor; page += 1) {
    if (signal.aborted || Date.now() - started > PAGE_START_BUDGET_MS) break;
    try {
      const next = await race(computer.search(query, signal, { ...filters, cursor: result.nextCursor }));
      hits.push(...next.hits);
      result = { ...next, hits, partial: result.partial || next.partial };
    } catch (error: unknown) {
      if (!signal.aborted) console.warn("[terminal-search] next page failed", computer.slug, error instanceof Error ? error.name : "unknown_error");
      break;
    }
  }
  return { ...result, partial: result.partial || result.nextCursor !== null };
}

export async function fanoutSearch(
  computers: readonly SearchComputer[],
  query: string,
  signal: AbortSignal,
  timeoutMs = PER_COMPUTER_TIMEOUT_MS,
  options: { filters?: SearchFilters; cache?: FanoutCache; now?: () => number } = {},
): Promise<FanoutResult> {
  const settled = await Promise.all(computers.map(async (computer) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    const race = <T,>(work: Promise<T>) => Promise.race([
      work,
      new Promise<never>((_, reject) => {
        if (controller.signal.aborted) reject(new Error("aborted"));
        controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    ]);
    try {
      const result = await searchPages(computer, query, controller.signal, options.filters, race);
      return { computer, result };
    } catch (error: unknown) {
      if (!signal.aborted) console.warn("[terminal-search] computer search failed", computer.slug, error instanceof Error ? error.name : "unknown_error");
      return { computer, result: null };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }));
  const groups: FanoutGroup[] = [];
  const unreachable: string[] = [];
  const incomplete: string[] = [];
  const cacheKey = `${query}\u0000${options.filters?.since ?? ""}\u0000${options.filters?.agentsOnly ? 1 : 0}`;
  for (const { computer, result } of settled) {
    if (!result) {
      unreachable.push(computer.slug);
      // An offline computer shows its last synced output, marked as such (S5).
      const cached = options.cache?.get(computer.slug, cacheKey);
      if (cached && cached.result.hits.length > 0) {
        groups.push({ computer: { slug: computer.slug, label: computer.label }, hits: cached.result.hits, partial: true, lastSeenAt: cached.at });
      }
      continue;
    }
    options.cache?.set(computer.slug, cacheKey, result, new Date((options.now ?? Date.now)()).toISOString());
    if (result.partial) incomplete.push(computer.slug);
    if (result.hits.length > 0) groups.push({ computer: { slug: computer.slug, label: computer.label }, hits: result.hits, partial: result.partial });
  }
  const matches = groups.reduce((sum, group) => sum + group.hits.length, 0);
  const searched = computers.length - unreachable.length;
  return {
    groups, matches, searched, total: computers.length, unreachable, incomplete,
    header: terminalSearchHeader({ matches, searched, total: computers.length, incomplete: incomplete.length > 0 }),
  };
}

export type FanoutState =
  | { phase: "idle" }
  | { phase: "loading"; showSkeleton: boolean; previous: FanoutResult | null }
  | { phase: "done"; result: FanoutResult };

export function useFanoutSearch(
  computers: readonly SearchComputer[],
  query: string,
  debounceMs = 120,
  options: { filters?: SearchFilters; cache?: FanoutCache } = {},
): FanoutState {
  const { filters, cache } = options;
  const since = filters?.since;
  const agentsOnly = filters?.agentsOnly;
  const trimmed = query.trim();
  const request = useMemo(() => ({ computers, trimmed, since, agentsOnly, cache }), [computers, trimmed, since, agentsOnly, cache]);
  const [observation, setObservation] = useState<{ request: typeof request; state: FanoutState }>();
  useEffect(() => {
    if (!request.trimmed) return;
    const controller = new AbortController();
    let skeleton: ReturnType<typeof setTimeout>;
    const debounce = setTimeout(() => {
      skeleton = setTimeout(() => {
        if (!controller.signal.aborted) setObservation({ request, state: { phase: "loading", showSkeleton: true, previous: null } });
      }, SKELETON_DELAY_MS);
      void fanoutSearch(request.computers, request.trimmed, controller.signal, PER_COMPUTER_TIMEOUT_MS, {
        filters: { ...(request.since ? { since: request.since } : {}), ...(request.agentsOnly ? { agentsOnly: true } : {}) },
        ...(request.cache ? { cache: request.cache } : {}),
      }).then(result => {
        clearTimeout(skeleton);
        if (!controller.signal.aborted) setObservation({ request, state: { phase: "done", result } });
      });
    }, debounceMs);
    return () => { clearTimeout(debounce); clearTimeout(skeleton); controller.abort(); };
  }, [request, debounceMs]);
  if (!trimmed) return { phase: "idle" };
  // Selection may run before the next debounced request starts. Only expose hits for this render's search.
  return observation?.request === request ? observation.state : { phase: "loading", showSkeleton: false, previous: null };
}
