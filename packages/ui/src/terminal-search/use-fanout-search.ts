// ⌘P / ⌘⇧F fan-out (spec 2772 S2, S5): ask every computer at once, 2 s each.
// A computer that times out or fails never blanks the others' results; a newer
// query aborts the older one.
import { useEffect, useRef, useState } from "react";
import { terminalSearchHeader, type TerminalSearchHit, type TerminalSearchResult } from "@matrix-os/contracts/terminal-search";

export const PER_COMPUTER_TIMEOUT_MS = 2_000;
export const SKELETON_DELAY_MS = 150;

export interface SearchComputer {
  /** Address prefix, e.g. `main`. */
  slug: string;
  /** Machine chip label, e.g. "Main computer". */
  label: string;
  search(query: string, signal: AbortSignal): Promise<TerminalSearchResult>;
}

export interface FanoutGroup {
  computer: { slug: string; label: string };
  hits: TerminalSearchHit[];
  partial: boolean;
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
): Promise<FanoutResult> {
  const settled = await Promise.all(computers.map(async (computer) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    try {
      const result = await Promise.race([
        computer.search(query, controller.signal),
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
  for (const { computer, result } of settled) {
    if (!result) { unreachable.push(computer.slug); continue; }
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

export function useFanoutSearch(computers: readonly SearchComputer[], query: string, debounceMs = 120): FanoutState {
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
      void fanoutSearch(computers, trimmed, controller.signal).then((result) => {
        clearTimeout(skeleton);
        if (controller.signal.aborted) return;
        last.current = result;
        setState({ phase: "done", result });
      });
    }, debounceMs);
    return () => { clearTimeout(debounce); controller.abort(); };
  }, [computers, query, debounceMs]);
  return state;
}
