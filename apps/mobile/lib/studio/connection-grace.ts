import { useEffect, useState } from "react";
import { AppState } from "react-native";

/** Nothing changes for this long after a missed heartbeat (spec 2794 MB-S4, quality bar §8 coyote time). */
export const RECONNECTING_AFTER_MS = 800;
/** Offline shows only after this long. */
export const OFFLINE_AFTER_MS = 5_000;
/** No Reconnecting state for this long after the app returns to the foreground. */
export const FOREGROUND_GRACE_MS = 800;

export type ConnectionView = "connected" | "reconnecting" | "offline" | "asleep";

export interface ConnectionFacts {
  /** When the current failure streak started; null while the computer answers. */
  failingSince: number | null;
  /** A sleeping free computer is never "offline". */
  asleep?: boolean;
  /** When the app last came to the foreground. */
  foregroundedAt?: number | null;
}

export function connectionView(facts: ConnectionFacts, now: number): ConnectionView {
  if (facts.asleep) return "asleep";
  if (facts.failingSince === null) return "connected";
  const since = Math.max(facts.failingSince, facts.foregroundedAt ?? Number.NEGATIVE_INFINITY);
  const elapsed = now - since;
  if (facts.foregroundedAt != null && now - facts.foregroundedAt < FOREGROUND_GRACE_MS) return "connected";
  if (elapsed < RECONNECTING_AFTER_MS) return "connected";
  if (now - facts.failingSince < OFFLINE_AFTER_MS) return "reconnecting";
  return "offline";
}

/** The next time `connectionView` can change, so a hook wakes once instead of polling. */
export function nextConnectionChange(facts: ConnectionFacts, now: number): number | null {
  if (facts.asleep || facts.failingSince === null) return null;
  const candidates = [
    facts.failingSince + RECONNECTING_AFTER_MS,
    facts.failingSince + OFFLINE_AFTER_MS,
    facts.foregroundedAt != null ? facts.foregroundedAt + FOREGROUND_GRACE_MS : Number.NaN,
  ].filter((at) => Number.isFinite(at) && at > now);
  return candidates.length > 0 ? Math.min(...candidates) : null;
}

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
