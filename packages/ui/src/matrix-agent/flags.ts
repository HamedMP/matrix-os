"use client";

import { useSyncExternalStore } from "react";
import { useFeatureFlag, type FeatureFlagSource } from "../feature-flags.js";

// swarm-stub: `client.flags.get` / `STUDIO_V2_FLAGS` from WS-2. Until they land, the
// overlay reads the two PostHog flags directly, plus the documented dev override
// (`MATRIX_FLAGS`, 2773 F1) that each renderer passes in from its build env, and a
// `matrix:flags` localStorage entry for the dev build. The override only reveals UI;
// every server route keeps its own gate.
export const STUDIO_V2_FLAG = "studio_v2";
export const STUDIO_V2_VOICE_FLAG = "studio_v2_voice";
export const MATRIX_FLAGS_STORAGE_KEY = "matrix:flags";

export function parseMatrixFlags(list: string | null | undefined): ReadonlySet<string> {
  return new Set((list ?? "").split(/[\s,]+/).map((flag) => flag.trim()).filter((flag) => /^[a-z0-9_]{1,64}$/.test(flag)).slice(0, 64));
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

/** True when every flag is in the override list. */
export function flagsAllow(list: string | null | undefined, flags: readonly string[]): boolean {
  const set = parseMatrixFlags(list);
  return flags.every((flag) => set.has(flag));
}

/**
 * `studio_v2 && studio_v2_voice`. Off while PostHog loads and off with no source and no
 * override: unlike rollout gates, the overlay has no server gate behind it, so a
 * self-hosted build without PostHog must not show it by accident.
 */
export function useStudioV2VoiceEnabled(source: FeatureFlagSource | undefined, devFlags?: string): boolean {
  const stored = useSyncExternalStore(subscribeStorage, readStoredFlags, () => null);
  const umbrella = useFeatureFlag(source, STUDIO_V2_FLAG);
  const voice = useFeatureFlag(source, STUDIO_V2_VOICE_FLAG);
  const flags = [STUDIO_V2_FLAG, STUDIO_V2_VOICE_FLAG];
  if (flagsAllow(devFlags, flags) || flagsAllow(stored, flags)) return true;
  return Boolean(source) && umbrella === true && voice === true;
}
