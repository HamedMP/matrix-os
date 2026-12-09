import { useSyncExternalStore } from "react";
import { STUDIO_V2_LIFECYCLE_POSTHOG_KEY, lifecycleFlagsOn } from "@matrix-os/ui/billing";
import { createDesktopFeatureFlagSource, onDesktopFeatureFlagClientChange } from "../support/desktop-feature-flags";

/**
 * Electron Desktop · the Studio v2 lifecycle switch (repo rule): installed
 * capability (VITE_MATRIX_FLAGS, until WS-2's client.flags) AND the PostHog
 * flag `studio-v2-lifecycle`. One subscription for the app; components use
 * the hook, host code (section ids) reads the current value.
 */
const listeners = new Set<() => void>();
const MAX_LISTENERS = 256;
let rollout: boolean | null = null;
let started = false;

function start(): void {
  if (started) return;
  started = true;
  const source = createDesktopFeatureFlagSource();
  // No PostHog in this build (local dev): the capability alone decides.
  if (!source) { rollout = true; return; }
  const notify = () => { for (const listener of [...listeners]) listener(); };
  // A new or cleared PostHog client (another account, sign-out): off until its own flag loads.
  onDesktopFeatureFlagClientChange(() => {
    rollout = null;
    notify();
  });
  source.subscribe(STUDIO_V2_LIFECYCLE_POSTHOG_KEY, (enabled) => {
    rollout = enabled === true;
    notify();
  });
}

export function studioLifecycleEnabledNow(): boolean {
  start();
  return lifecycleFlagsOn(import.meta.env.VITE_MATRIX_FLAGS) && rollout === true;
}

function subscribe(listener: () => void): () => void {
  start();
  if (listeners.size >= MAX_LISTENERS) throw new Error("[settings] too many lifecycle flag listeners");
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStudioLifecycleEnabled(): boolean {
  return useSyncExternalStore(subscribe, studioLifecycleEnabledNow, studioLifecycleEnabledNow);
}
