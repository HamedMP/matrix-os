import { STUDIO_V2_FLAG_NAMES, type StudioV2Flag } from "@matrix-os/contracts/public-api";

/** Flags from `system.describe` (spec 2773 F2). Renderers never call PostHog for gating. */
export interface ClientFlags {
  /** The last known value; off until the first describe. */
  get(name: StudioV2Flag): boolean;
  /** Re-reads `system.describe`. Keeps the last values when it fails. */
  refresh(): Promise<void>;
  /** Called after values change. */
  subscribe(listener: () => void): () => void;
  readonly loaded: boolean;
}

export function createClientFlags(read: () => Promise<Partial<Record<StudioV2Flag, boolean>>>): ClientFlags {
  let values: Partial<Record<StudioV2Flag, boolean>> = {};
  let loaded = false;
  const listeners = new Set<() => void>();
  let inFlight: Promise<void> | null = null;
  return {
    get loaded() { return loaded; },
    get: (name) => values[name] === true,
    refresh() {
      inFlight ??= (async () => {
        try {
          const next = await read();
          const changed = !loaded || STUDIO_V2_FLAG_NAMES.some((flag) => (next[flag] === true) !== (values[flag] === true));
          values = next;
          loaded = true;
          if (changed) for (const listener of [...listeners]) listener();
        } catch (error: unknown) {
          console.warn("[matrix-client] flags refresh failed", error instanceof Error ? error.name : "UnknownError");
        } finally { inFlight = null; }
      })();
      return inFlight;
    },
    subscribe(listener) {
      if (listeners.size >= 256) throw new Error("Too many flag listeners");
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
