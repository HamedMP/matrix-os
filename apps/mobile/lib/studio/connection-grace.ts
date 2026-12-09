import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { connectionView, nextConnectionChange, type ConnectionFacts, type ConnectionView } from "@matrix-os/contracts/mobile";

export { FOREGROUND_GRACE_MS, OFFLINE_AFTER_MS, RECONNECTING_AFTER_MS, connectionView, nextConnectionChange, type ConnectionFacts, type ConnectionView } from "@matrix-os/contracts/mobile";

let lastForegroundAt: number | null = null;

/** Tracks foreground returns so a resumed app never flashes Reconnecting. */
export function useForegroundedAt(): number | null {
  const [at, setAt] = useState<number | null>(lastForegroundAt);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        lastForegroundAt = Date.now();
        setAt(lastForegroundAt);
      }
    });
    return () => subscription.remove();
  }, []);
  return at;
}

/** Re-renders exactly when the grace window moves the view. */
export function useConnectionView(facts: ConnectionFacts): ConnectionView {
  const [now, setNow] = useState(() => Date.now());
  const { failingSince, asleep, foregroundedAt } = facts;
  useEffect(() => {
    const current = Date.now();
    const stale = connectionView({ failingSince, asleep, foregroundedAt }, now) !== connectionView({ failingSince, asleep, foregroundedAt }, current);
    const next = nextConnectionChange({ failingSince, asleep, foregroundedAt }, current);
    if (!stale && next === null) return;
    const timer = setTimeout(() => setNow(Date.now()), stale ? 0 : (next ?? current) - current + 1);
    return () => clearTimeout(timer);
  }, [failingSince, asleep, foregroundedAt, now]);
  return connectionView({ failingSince, asleep, foregroundedAt }, now);
}

/** One timer for many computers: re-renders when any of their views can change. */
export function useConnectionViews(failingSince: Readonly<Record<string, number | null>>, foregroundedAt: number | null): Record<string, ConnectionView> {
  const [now, setNow] = useState(() => Date.now());
  const signature = JSON.stringify(failingSince);
  useEffect(() => {
    const parsed = JSON.parse(signature) as Record<string, number | null>;
    const current = Date.now();
    const stale = Object.values(parsed).some((since) =>
      connectionView({ failingSince: since, foregroundedAt }, now) !== connectionView({ failingSince: since, foregroundedAt }, current));
    const next = Object.values(parsed)
      .map((since) => nextConnectionChange({ failingSince: since, foregroundedAt }, current))
      .filter((at): at is number => at !== null);
    if (!stale && next.length === 0) return;
    const delay = stale ? 0 : Math.min(...next) - current + 1;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [signature, foregroundedAt, now]);
  return Object.fromEntries(Object.entries(failingSince).map(([id, since]) => [id, connectionView({ failingSince: since, foregroundedAt }, now)]));
}
