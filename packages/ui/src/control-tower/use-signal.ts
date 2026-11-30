"use client";

import { useEffect, useEffectEvent } from "react";
import type { ControlTowerClient, ControlTowerEvent } from "./client.js";

/** Coalesces bursts of change signals into one refetch. */
const REFRESH_DEBOUNCE_MS = 150;

/** Listens for relevant signals and calls `onSignal` once per burst. The returned function stops both the listener and any pending call. */
export function listenForSignals(client: ControlTowerClient, relevant: (event: ControlTowerEvent) => boolean, onSignal: (event: ControlTowerEvent) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = client.subscribe((event) => {
    if (!relevant(event)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => onSignal(event), REFRESH_DEBOUNCE_MS);
  });
  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
    unsubscribe();
  };
}

/**
 * Change signals, debounced, while mounted and enabled. The handlers are
 * effect events, so a new message does not resubscribe (and reconnect) the feed.
 */
export function useDebouncedSignal(client: ControlTowerClient, enabled: boolean, relevant: (event: ControlTowerEvent) => boolean, onSignal: (event: ControlTowerEvent) => void): void {
  const isRelevant = useEffectEvent(relevant);
  const signal = useEffectEvent(onSignal);
  useEffect(() => {
    if (!enabled) return undefined;
    const stop = listenForSignals(client, (event) => isRelevant(event), (event) => signal(event));
    return stop;
  }, [client, enabled]);
}
