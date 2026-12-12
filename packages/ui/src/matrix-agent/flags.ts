"use client";

import { useSyncExternalStore } from "react";
import { useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";
import { createListenerSet } from "./listeners.js";

// swarm-stub: STUDIO_V2_FLAGS / parseMatrixFlagsEnv / client.flags.get from WS-2
// (`@matrix-os/contracts/public-api`). This mirrors that contract for the WS-14 flags
// only, so the swap is mechanical once ENG-635 and WS-2 A1 are on main:
// - `MATRIX_FLAGS` is a comma list; `all` turns every flag on and `-name` forces one off;
// - per flag the dev override wins, then the PostHog value, then off;
// - a flag is on only when its whole parent chain is on.
// Renderers pass their build-time MATRIX_FLAGS; the dev build also reads a
// `matrix:flags` localStorage entry. This only reveals UI; servers keep their own gates.
export const STUDIO_V2_FLAG = "studio_v2";
export const STUDIO_V2_VOICE_FLAG = "studio_v2_voice";
export const STUDIO_V2_VOICE_LOCAL_STT_FLAG = "studio_v2_voice_local_stt";
export const MATRIX_FLAGS_STORAGE_KEY = "matrix:flags";

export type VoiceFlag = typeof STUDIO_V2_FLAG | typeof STUDIO_V2_VOICE_FLAG | typeof STUDIO_V2_VOICE_LOCAL_STT_FLAG;
const PARENT: Record<VoiceFlag, VoiceFlag | null> = {
  studio_v2: null,
  studio_v2_voice: "studio_v2",
  studio_v2_voice_local_stt: "studio_v2_voice",
};
const VOICE_FLAGS = Object.keys(PARENT) as VoiceFlag[];
const MAX_MATRIX_FLAGS_CHARS = 4096;

export type VoiceFlagValues = Partial<Record<VoiceFlag, boolean>>;

function isVoiceFlag(name: string): name is VoiceFlag {
  return Object.hasOwn(PARENT, name);
}

/** Same grammar as WS-2 `parseMatrixFlagsEnv`, restricted to the flags WS-14 reads. */
export function parseMatrixFlags(value: string | null | undefined): VoiceFlagValues {
  const values: VoiceFlagValues = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") for (const flag of VOICE_FLAGS) values[flag] = !off;
    else if (isVoiceFlag(name)) values[name] = !off;
  }
  return values;
}

/** Effective value: override, then platform/PostHog, then off; on only if every ancestor is on. */
export function resolveVoiceFlag(flag: VoiceFlag, overrides: readonly VoiceFlagValues[], platform: VoiceFlagValues): boolean {
  let current: VoiceFlag | null = flag;
  while (current) {
    const name: VoiceFlag = current;
    const override = overrides.find((values) => values[name] !== undefined)?.[name];
    if (!(override ?? platform[name] ?? false)) return false;
    current = PARENT[name];
  }
  return true;
}

function readStoredFlags(): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(MATRIX_FLAGS_STORAGE_KEY);
  } catch (error: unknown) {
    // Sandboxed or privacy-mode storage: the override is simply absent.
    console.warn("[matrix-agent] flag override unavailable:", error instanceof Error ? error.name : typeof error);
    return null;
  }
}

const subscribeStorage = (listener: () => void) => {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => { if (event.key === MATRIX_FLAGS_STORAGE_KEY) listener(); };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
};

function posthogValue(value: boolean | null, source: FeatureFlagSource | undefined): boolean | undefined {
  // Without a PostHog project the flag is unknown there, so it reads as off.
  return source && value === true ? true : undefined;
}

/**
 * `studio_v2_voice` (and its parent `studio_v2`). Off while PostHog loads, and off with
 * no PostHog project and no override: the overlay has no server gate behind it, so a
 * self-hosted build must not show it by accident.
 */
export function useVoiceFlag(flag: VoiceFlag, source: FeatureFlagSource | undefined, devFlags?: string): boolean {
  const stored = useSyncExternalStore(subscribeStorage, readStoredFlags, () => null);
  const umbrella = useFeatureFlag(source, STUDIO_V2_FLAG);
  const voice = useFeatureFlag(source, STUDIO_V2_VOICE_FLAG);
  const localStt = useFeatureFlag(source, STUDIO_V2_VOICE_LOCAL_STT_FLAG);
  const platform: VoiceFlagValues = {
    studio_v2: posthogValue(umbrella, source), studio_v2_voice: posthogValue(voice, source), studio_v2_voice_local_stt: posthogValue(localStt, source),
  };
  // The stored entry is the more specific (per device) override, so it is read first.
  return resolveVoiceFlag(flag, [parseMatrixFlags(stored), parseMatrixFlags(devFlags)], platform);
}

export function useStudioV2VoiceEnabled(source: FeatureFlagSource | undefined, devFlags?: string): boolean {
  return useVoiceFlag(STUDIO_V2_VOICE_FLAG, source, devFlags);
}

/**
 * One flag subscription per renderer: three PostHog listeners in total however many
 * components ask (the source caps pending listeners). Hosts create it once at module
 * scope and read it with `useVoiceFlagStore`.
 */
export function createVoiceFlagStore(source: FeatureFlagSource | undefined, devFlags?: string) {
  const posthog: VoiceFlagValues = {};
  const listeners = createListenerSet();
  let unsubscribe: Array<() => void> = [];
  let snapshot = { voice: false, localStt: false };
  const compute = () => {
    const overrides = [parseMatrixFlags(readStoredFlags()), parseMatrixFlags(devFlags)];
    const platform = source ? posthog : {};
    const next = { voice: resolveVoiceFlag(STUDIO_V2_VOICE_FLAG, overrides, platform), localStt: resolveVoiceFlag(STUDIO_V2_VOICE_LOCAL_STT_FLAG, overrides, platform) };
    if (next.voice !== snapshot.voice || next.localStt !== snapshot.localStt) {
      snapshot = next;
      listeners.notify();
    }
  };
  const start = () => {
    if (source) {
      for (const flag of VOICE_FLAGS) {
        unsubscribe.push(source.subscribe(flag, (enabled) => { posthog[flag] = enabled === true ? true : undefined; compute(); }));
      }
    }
    const offStorage = subscribeStorage(compute);
    unsubscribe.push(offStorage);
    compute();
  };
  return {
    subscribe(listener: () => void): () => void {
      if (listeners.size() === 0) start();
      const remove = listeners.add(listener);
      return () => {
        remove();
        if (listeners.size() === 0) { for (const off of unsubscribe) off(); unsubscribe = []; }
      };
    },
    getSnapshot: () => snapshot,
  };
}
export type VoiceFlagStore = ReturnType<typeof createVoiceFlagStore>;

const OFF = { voice: false, localStt: false };
export function useVoiceFlagStore(store: VoiceFlagStore): { voice: boolean; localStt: boolean } {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => OFF);
}
