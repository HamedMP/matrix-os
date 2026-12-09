import { useCallback, useSyncExternalStore } from "react";
import { lookupMatrixFlag } from "@matrix-os/contracts/studio";
import { FEATURE_FLAG_TIMEOUT_MS, type FeatureFlagSource } from "../../feature-flags.js";

const MAX_TRACKED_FLAGS = 64;
/** Mounted consumers per lookup (one listener each). */
export const MAX_FLAG_LOOKUP_LISTENERS = 512;

export interface RegistryFlagLookup {
  /** Synchronous answer for registry filtering: local override, then PostHog's value, else off (fail closed). */
  isFlagOn(flag: string): boolean;
  subscribe(listener: () => void): () => void;
  version(): number;
  dispose(): void;
}

/**
 * Per-flag lookup for entries owned by other workstreams (rail items, panes, commands, surfaces). The local
 * MATRIX_FLAGS list overrides; otherwise each flag is subscribed to PostHog the first time it is asked
 * about (at most 64 flags, oldest evicted) and reads off until PostHog answers or after the 4 s timeout.
 */
// swarm-stub: WS-2 `client.flags.get(name)` replaces the PostHog source + local list.
export function createRegistryFlagLookup(source: FeatureFlagSource | undefined, overrides: ReadonlyMap<string, boolean>, timeoutMs = FEATURE_FLAG_TIMEOUT_MS): RegistryFlagLookup {
  const values = new Map<string, boolean>();
  const subscriptions = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  let version = 0;
  const bump = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  const track = (flag: string) => {
    if (!source || subscriptions.has(flag)) return;
    if (subscriptions.size >= MAX_TRACKED_FLAGS) {
      const [oldest, stop] = subscriptions.entries().next().value as [string, () => void];
      stop();
      subscriptions.delete(oldest);
      values.delete(oldest);
    }
    const timer = setTimeout(() => {
      if (!values.has(flag)) { values.set(flag, false); bump(); }
    }, timeoutMs);
    const unsubscribe = source.subscribe(flag, (enabled) => {
      clearTimeout(timer);
      const next = enabled === true;
      if (values.get(flag) !== next) { values.set(flag, next); bump(); }
    });
    subscriptions.set(flag, () => { clearTimeout(timer); unsubscribe(); });
  };
  const remote = (flag: string): boolean => {
    track(flag);
    return values.get(flag) === true;
  };
  return {
    isFlagOn(flag) {
      // A flag is on only when studio_v2 is on too (WS-2 parent rule); local overrides win at each level.
      // Both are read (and so subscribed) every time: short-circuiting would never subscribe the child.
      const own = lookupMatrixFlag(overrides, flag, remote(flag));
      const parent = flag === "studio_v2" || lookupMatrixFlag(overrides, "studio_v2", remote("studio_v2"));
      return parent && own;
    },
    subscribe(listener) {
      // Bounded: one listener per mounted consumer, removed on unmount; extra subscribers are refused.
      if (listeners.size >= MAX_FLAG_LOOKUP_LISTENERS && !listeners.has(listener)) {
        console.warn(`[studio] flag lookup: listener limit (${MAX_FLAG_LOOKUP_LISTENERS}) reached; this consumer will not update`);
        return () => undefined;
      }
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    dispose() {
      for (const stop of subscriptions.values()) stop();
      subscriptions.clear();
      values.clear();
      listeners.clear();
    },
  };
}

/** Re-renders when any tracked flag changes; returns a stable-per-version `isFlagOn`. */
export function useRegistryFlagLookup(lookup: RegistryFlagLookup): (flag: string) => boolean {
  const current = useSyncExternalStore(lookup.subscribe, lookup.version, lookup.version);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `current` is the change signal for the lookup's values
  return useCallback((flag: string) => lookup.isFlagOn(flag), [lookup, current]);
}
