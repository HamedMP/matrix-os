// ⌘P / ⌘⇧F fan-out (spec 2772 S2, S5): ask every computer at once, 2 s each.
// A computer that times out or fails never blanks the others' results; a newer
// query aborts the older one.
import { useEffect, useRef, useState } from "react";
import { terminalSearchHeader, type TerminalSearchHit, type TerminalSearchResult } from "@matrix-os/contracts/terminal-search";

export const PER_COMPUTER_TIMEOUT_MS = 2_000;
export const SKELETON_DELAY_MS = 150;

export interface SearchFilters {
  /** ISO time: only terminals active since then (⌘⇧F "Last 24 h"). */
  since?: string;
  agentsOnly?: boolean;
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
  header: string;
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
    try {
      const result = await Promise.race([
        computer.search(query, controller.signal, options.filters),
        new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })),
      ]);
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
    if (result.hits.length > 0) groups.push({ computer: { slug: computer.slug, label: computer.label }, hits: result.hits, partial: result.partial });
  }
  const matches = groups.reduce((sum, group) => sum + group.hits.length, 0);
  const searched = computers.length - unreachable.length;
  return { groups, matches, searched, total: computers.length, unreachable, header: terminalSearchHeader({ matches, searched, total: computers.length }) };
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
  const [state, setState] = useState<FanoutState>({ phase: "idle" });
  const last = useRef<FanoutResult | null>(null);
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) { setState({ phase: "idle" }); return; }
    const controller = new AbortController();
    const debounce = setTimeout(() => {
      setState({ phase: "loading", showSkeleton: false, previous: last.current });
      const skeleton = setTimeout(() => {
        if (!controller.signal.aborted) setState((current) => (current.phase === "loading" ? { ...current, showSkeleton: true } : current));
      }, SKELETON_DELAY_MS);
      void fanoutSearch(computers, trimmed, controller.signal, PER_COMPUTER_TIMEOUT_MS, {
        filters: { ...(since ? { since } : {}), ...(agentsOnly ? { agentsOnly } : {}) },
        ...(cache ? { cache } : {}),
      }).then((result) => {
        clearTimeout(skeleton);
        if (controller.signal.aborted) return;
        last.current = result;
        setState({ phase: "done", result });
      });
    }, debounceMs);
    return () => { clearTimeout(debounce); controller.abort(); };
  }, [computers, query, debounceMs, since, agentsOnly, cache]);
  return state;
}
