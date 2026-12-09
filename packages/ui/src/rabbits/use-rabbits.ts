import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";
import { useRetireUndo, visibleRabbitRows, type RabbitRetireUndo } from "./use-retire-undo.js";

/** One Matrix computer that can hold rabbit records (spec "Where rabbits live"). */
export interface RabbitComputerSource {
  id: string;
  label: string;
  client: RabbitsClient;
}

export interface RabbitSlice {
  computerId: string;
  label: string;
  state: "loading" | "ready" | "error";
  rabbits: RabbitSummary[];
  asOf: string | null;
  /** Data is from an earlier fetch because the latest one failed. */
  stale: boolean;
  /** Client time the fetch behind `rabbits` started (absent before the first successful fetch). */
  requestedAt?: number;
  error?: RabbitsClientError["code"];
}

/** The WS-3 boot rule: at most 6 computers in flight; the client cache keeps 10 slices. */
export const RABBIT_FANOUT_CONCURRENCY = 6;
export const RABBIT_MAX_COMPUTERS = 10;
export const RABBIT_REFRESH_MS = 15_000;
/** Pages followed per computer per refresh (100 rabbits each). */
export const RABBIT_MAX_PAGES = 10;

/**
 * Fetches each computer's gallery with bounded concurrency. One computer
 * failing marks only its own slice; earlier rabbits stay, marked stale.
 */
export async function fetchRabbitSlices(
  computers: readonly RabbitComputerSource[],
  previous: ReadonlyMap<string, RabbitSlice>,
  options: { signal?: AbortSignal; concurrency?: number; onSlice?: (slice: RabbitSlice) => void } = {},
): Promise<RabbitSlice[]> {
  const targets = computers.slice(0, RABBIT_MAX_COMPUTERS);
  const results: RabbitSlice[] = new Array(targets.length);
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const index = next++;
      const computer = targets[index]!;
      const requestedAt = Date.now();
      let slice: RabbitSlice;
      try {
        let page = await computer.client.list({ limit: 100 }, options.signal);
        const rabbits = [...page.rabbits];
        // Follow the cursor so every rabbit appears, bounded per refresh.
        for (let pages = 1; page.nextCursor && pages < RABBIT_MAX_PAGES; pages += 1) {
          page = await computer.client.list({ limit: 100, cursor: page.nextCursor }, options.signal);
          rabbits.push(...page.rabbits);
        }
        slice = { computerId: computer.id, label: computer.label, state: "ready", rabbits, asOf: page.asOf, stale: false, requestedAt };
      } catch (error: unknown) {
        if (options.signal?.aborted) throw error;
        const code = error instanceof RabbitsClientError ? error.code : "unavailable";
        const before = previous.get(computer.id);
        slice = before && before.rabbits.length > 0
          ? { ...before, state: "ready", stale: true, error: code }
          : { computerId: computer.id, label: computer.label, state: "error", rabbits: [], asOf: null, stale: false, error: code };
      }
      results[index] = slice;
      options.onSlice?.(slice);
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? RABBIT_FANOUT_CONCURRENCY, targets.length) }, worker));
  return results;
}

/** Merged gallery: "The rabbit" first, then each computer's order. */
export function mergeRabbitSlices(slices: readonly RabbitSlice[]): Array<RabbitSummary & { computerId: string }> {
  const all = slices.flatMap((slice) => slice.rabbits.map((rabbit) => ({ ...rabbit, computerId: slice.computerId })));
  return [...all.filter((rabbit) => rabbit.isMatrixRabbit).slice(0, 1), ...all.filter((rabbit) => !rabbit.isMatrixRabbit)];
}

export function useRabbits(computers: readonly RabbitComputerSource[]) {
  const [slices, setSlices] = useState<RabbitSlice[]>(() => computers.slice(0, RABBIT_MAX_COMPUTERS).map((computer) => ({
    computerId: computer.id, label: computer.label, state: "loading", rabbits: [], asOf: null, stale: false,
  })));
  const latest = useRef(new Map<string, RabbitSlice>());
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  // The generation whose fetch has settled; the next refresh is scheduled only after it.
  const [settled, setSettled] = useState(-1);

  useEffect(() => {
    const controller = new AbortController();
    // Forget computers the host no longer lists, so their rabbits leave and the cache stays capped.
    const current = new Set(computers.slice(0, RABBIT_MAX_COMPUTERS).map((computer) => computer.id));
    for (const id of [...latest.current.keys()]) if (!current.has(id)) latest.current.delete(id);
    // Reconcile with the current computers: drop the ones the host no longer lists and show a newly listed one as
    // loading at once, so a count never reads complete while it has not answered yet (Codex r6 P1-7).
    setSlices((slices) => {
      const known = new Set(slices.map((slice) => slice.computerId));
      const added = computers.slice(0, RABBIT_MAX_COMPUTERS).filter((computer) => !known.has(computer.id)).map((computer): RabbitSlice => ({
        computerId: computer.id, label: computer.label, state: "loading", rabbits: [], asOf: null, stale: false,
      }));
      if (added.length === 0 && slices.every((slice) => current.has(slice.computerId))) return slices;
      return [...slices.filter((slice) => current.has(slice.computerId)), ...added];
    });
    fetchRabbitSlices(computers, latest.current, {
      signal: controller.signal,
      onSlice: (slice) => {
        if (controller.signal.aborted) return;
        latest.current.set(slice.computerId, slice);
        setSlices((current) => current.some((entry) => entry.computerId === slice.computerId)
          ? current.map((entry) => entry.computerId === slice.computerId ? slice : entry)
          : [...current, slice]);
      },
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) console.warn("[rabbits] gallery refresh failed", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => {
      // The next refresh waits for this one, so a slow computer that pages can always finish.
      if (!controller.signal.aborted) setSettled(generation);
    });
    return () => { controller.abort(); };
  }, [computers, generation]);

  useEffect(() => {
    if (settled !== generation) return;
    const timer = setTimeout(refresh, RABBIT_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [settled, generation, refresh]);

  // Stable between refreshes, so a host that shares this inventory does not re-render its consumers for nothing.
  return useMemo(() => ({ slices, rabbits: mergeRabbitSlices(slices), refresh }), [slices, refresh]);
}

export type RabbitInventory = ReturnType<typeof useRabbits>;

/** One inventory subscription a host shares between a count badge and an embedded gallery (Agents 3c.1). */
export interface RabbitsInventorySource {
  computers: readonly RabbitComputerSource[];
  /** `rabbits` are the visible rows: a pending or just-committed Retire is already left out, as the gallery shows. */
  inventory: RabbitInventory;
  /** Retire with Undo, owned here so a pending retire and its window outlive the embedded gallery (Codex r6 P1-6). */
  retire: RabbitRetireUndo;
}

export function useRabbitsInventorySource(computers: readonly RabbitComputerSource[]): RabbitsInventorySource {
  const raw = useRabbits(computers);
  const retire = useRetireUndo(raw.refresh);
  const inventory = useMemo(() => ({ ...raw, rabbits: visibleRabbitRows(raw.rabbits, raw.slices, retire.hidden) }), [raw, retire.hidden]);
  return useMemo(() => ({ computers, inventory, retire }), [computers, inventory, retire]);
}

export type RabbitInventoryCountState = "loading" | "ready" | "partial" | "unavailable";

/**
 * The count a badge may show. "partial" counts the rows that arrived while a computer failed or is stale;
 * "unavailable" has nothing to count, so a host shows no number rather than a confident zero.
 */
export function rabbitInventoryCount(inventory: Pick<RabbitInventory, "slices" | "rabbits">): { state: RabbitInventoryCountState; count: number } {
  const { slices } = inventory;
  const count = inventory.rabbits.length;
  if (slices.length === 0) return { state: "unavailable", count: 0 };
  if (slices.every((slice) => slice.state === "loading")) return { state: "loading", count: 0 };
  const failed = slices.some((slice) => slice.state === "error" || slice.stale);
  if (failed && count === 0 && slices.every((slice) => slice.state !== "ready")) return { state: "unavailable", count: 0 };
  return { state: failed || slices.some((slice) => slice.state === "loading") ? "partial" : "ready", count };
}
