import { useEffect, useState, useSyncExternalStore } from "react";
import type { AgentsInboxStore } from "./inbox-store.js";

/** Subscribes to a store; the snapshot array is replaced on every change, so it is a stable selector. */
export function useAgentsInbox(store: AgentsInboxStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** A clock for relative ages that ticks every 30 s. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function useActivityReview(store: AgentsInboxStore) {
  const snapshot = store.activityReview?.current ?? noReview;
  return useSyncExternalStore(store.subscribe, snapshot, snapshot);
}

const noReview = () => null;
