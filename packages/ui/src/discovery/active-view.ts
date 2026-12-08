import { useEffect, useState, useSyncExternalStore } from "react";
import type { DiscoveryView } from "@matrix-os/contracts/discovery";

/**
 * The view the Studio Discover tab shows, for the Team rail's `aria-current`. The tab and the
 * rail are separate React trees inside one renderer; the most recently changed tab owns it.
 */
let owner: symbol | null = null;
let current: DiscoveryView | null = null;
/** One subscriber per mounted rail pane; the cap guards a leak, not a real limit. */
const MAX_LISTENERS = 64;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error: unknown) {
      console.warn("[discover] active view listener failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size >= MAX_LISTENERS) {
    console.warn("[discover] active view listener cap reached");
    return () => undefined;
  }
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Publishes `view` for as long as the calling Discover tab is mounted. */
export function usePublishDiscoverView(view: DiscoveryView, enabled: boolean): void {
  const [self] = useState(() => Symbol("discover-tab"));
  useEffect(() => {
    if (!enabled) return;
    return () => {
      if (owner !== self) return;
      owner = null;
      current = null;
      emit();
    };
  }, [enabled, self]);
  useEffect(() => {
    if (!enabled) return;
    owner = self;
    if (current !== view) { current = view; emit(); }
  }, [enabled, self, view]);
}

/** The view the Studio Discover tab shows, or null when no Discover tab is mounted. */
export function useDiscoverActiveView(): DiscoveryView | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}
