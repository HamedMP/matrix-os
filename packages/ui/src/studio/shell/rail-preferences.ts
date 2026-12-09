import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  DEFAULT_STUDIO_RAIL_PREFS, StudioRailPrefsV1Schema, type StudioRailLists, type StudioRailPrefsV1, type StudioRailSetInput,
} from "@matrix-os/contracts/studio";

export type RailSetResult = { ok: true; prefs: StudioRailPrefsV1 } | { ok: false; reason: "conflict" | "failed" };

/**
 * The signed-in account's rail preferences (D66). Hosts back it with the root SDK on the
 * authenticated platform transport, so it does not change with the selected computer; a new
 * account is a new source.
 */
export interface RailPreferencesSource {
  get(): Promise<StudioRailPrefsV1>;
  set(input: StudioRailSetInput): Promise<RailSetResult>;
  /** Calls `onInvalidate` when the stream goes live, on each committed revision and on resync. */
  subscribe(onInvalidate: () => void): () => void;
}

/** A change computed from the latest preferences, so it can be reapplied after a conflict. */
export type RailChange = (prefs: StudioRailPrefsV1) => StudioRailLists | null;

export interface RailCustomizeController {
  prefs: StudioRailPrefsV1;
  /** False until the first read lands; edits wait for it. */
  ready: boolean;
  error: string | null;
  edit(change: RailChange): void;
  dismissError(): void;
}

export const RAIL_SAVE_FAILED = "Couldn't save the rail. Try again.";
/** Edits waiting to be written. A further edit is dropped. */
const MAX_PENDING = 16;

interface Snapshot { prefs: StudioRailPrefsV1; ready: boolean; error: string | null }

function applyChange(prefs: StudioRailPrefsV1, change: RailChange): StudioRailPrefsV1 {
  const lists = change(prefs);
  return lists ? { ...prefs, ...lists } : prefs;
}

/**
 * One store per source. Edits show at once and are written one at a time against the confirmed
 * revision. A conflict rereads and reapplies the same change once; any other failure drops the
 * edit and reports it. A disposed store ignores late answers, so an account switch cannot show the
 * previous account's rail.
 */
export function createRailPreferencesStore(source: RailPreferencesSource, initial: StudioRailPrefsV1 | null = null) {
  let confirmed = initial ?? DEFAULT_STUDIO_RAIL_PREFS;
  let ready = false;
  let error: string | null = null;
  let busy = false;
  let disposed = false;
  const pending: RailChange[] = [];
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = { prefs: confirmed, ready, error };

  const publish = () => {
    snapshot = { prefs: pending.reduce(applyChange, confirmed), ready, error };
    for (const listener of [...listeners]) listener();
  };

  const accept = (next: StudioRailPrefsV1) => {
    if (next.revision >= confirmed.revision) confirmed = next;
  };

  async function read(): Promise<boolean> {
    try {
      const next = StudioRailPrefsV1Schema.parse(await source.get());
      if (disposed) return false;
      accept(next);
      return true;
    } catch (err: unknown) {
      if (!disposed) console.warn("[studio] rail preferences read failed", err instanceof Error ? err.name : "unknown");
      return false;
    }
  }

  async function write(change: RailChange): Promise<"done" | "failed" | "disposed"> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const lists = change(confirmed);
      if (!lists) return "done";
      let result: RailSetResult;
      try {
        result = await source.set({ ...lists, baseRevision: confirmed.revision });
      } catch (err: unknown) {
        console.warn("[studio] rail preferences write failed", err instanceof Error ? err.name : "unknown");
        result = { ok: false, reason: "failed" };
      }
      if (disposed) return "disposed";
      if (result.ok) {
        const parsed = StudioRailPrefsV1Schema.safeParse(result.prefs);
        if (parsed.success) accept(parsed.data);
        return "done";
      }
      if (result.reason !== "conflict" || attempt > 0) return "failed";
      if (!(await read())) return disposed ? "disposed" : "failed";
    }
    return "failed";
  }

  async function pump() {
    if (busy || disposed || !ready || pending.length === 0) return;
    busy = true;
    const outcome = await write(pending[0]!);
    busy = false;
    if (outcome === "disposed") return;
    pending.shift();
    if (outcome === "failed") error = RAIL_SAVE_FAILED;
    publish();
    void pump();
  }

  async function refresh() {
    if (await read()) {
      ready = true;
      publish();
      void pump();
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    start() {
      disposed = false;
      const stop = source.subscribe(() => void refresh());
      return () => {
        disposed = true;
        stop();
      };
    },
    edit(change: RailChange) {
      if (!ready || pending.length >= MAX_PENDING) return;
      pending.push(change);
      error = null;
      publish();
      void pump();
    },
    dismissError() {
      error = null;
      publish();
    },
  };
}

/** `null` without a source (signed out): the rail shows the defaults and More offers no picker. */
export function useRailPreferences(source: RailPreferencesSource | null, initial: StudioRailPrefsV1 | null = null): RailCustomizeController | null {
  // The first-paint copy only seeds a new store; it must not rebuild one.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const store = useMemo(() => (source ? createRailPreferencesStore(source, initial) : null), [source]);
  useEffect(() => store?.start(), [store]);
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.getSnapshot ?? nullSnapshot,
    store?.getSnapshot ?? nullSnapshot,
  );
  return useMemo(() => (store && snapshot
    ? { ...snapshot, edit: store.edit, dismissError: store.dismissError }
    : null), [store, snapshot]);
}

const noopSubscribe = () => () => undefined;
const nullSnapshot = (): Snapshot | null => null;
