"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DESKTOP_NEW_APP_UNDO_MS } from "@matrix-os/contracts";
import type { DesktopExtrasHandle } from "./use-desktop-extras";

/** Only placements this recent announce themselves; older ones just keep their badge. */
const ARRIVAL_WINDOW_MS = 15_000;
const MAX_ANNOUNCED = 256;

export interface NewAppArrival {
  path: string;
  message: string;
}

/**
 * D-9 on the client: when a new app lands on the Desktop (the gateway wrote its
 * placement with `badge: "new"`), show "Added to your desktop" with a 5 s Undo.
 * Undo removes only the placement; the app and its `addedAt` record stay, so it
 * is not placed again. Opening the app clears the badge.
 */
export function useNewAppArrivals(extras: DesktopExtrasHandle, now: () => number = Date.now): {
  arrival: NewAppArrival | null;
  undo: () => void;
  dismiss: () => void;
  markOpened: (path: string) => void;
  hasBadge: (path: string) => boolean;
} {
  const { state, update } = extras;
  const announced = useRef(new Set<string>());
  const [arrival, setArrival] = useState<NewAppArrival | null>(null);

  useEffect(() => {
    if (!state) return;
    for (const [path, meta] of Object.entries(state.desktopExtras.iconMeta)) {
      if (meta.badge !== "new" || announced.current.has(path)) continue;
      announced.current.add(path);
      if (announced.current.size > MAX_ANNOUNCED) {
        const oldest = announced.current.values().next().value;
        if (oldest !== undefined) announced.current.delete(oldest);
      }
      const onDesktop = state.document.desktop.icons.some((icon) => icon.path === path);
      if (onDesktop && now() - Date.parse(meta.addedAt) <= ARRIVAL_WINDOW_MS) {
        setArrival({ path, message: "Added to your desktop" });
      }
    }
  }, [now, state]);

  useEffect(() => {
    if (!arrival) return;
    const timer = setTimeout(() => setArrival((current) => current === arrival ? null : current), DESKTOP_NEW_APP_UNDO_MS);
    return () => clearTimeout(timer);
  }, [arrival]);

  const undo = useCallback(() => {
    if (!arrival) return;
    const { path } = arrival;
    setArrival(null);
    void update((latest) => {
      const meta = latest.desktopExtras.iconMeta[path];
      if (!latest.document.desktop.icons.some((icon) => icon.path === path)) return null;
      return {
        desktop: { icons: latest.document.desktop.icons.filter((icon) => icon.path !== path) },
        ...(meta ? { desktopExtras: { iconMeta: { [path]: { addedAt: meta.addedAt, ...(meta.openedAt ? { openedAt: meta.openedAt } : {}) } } } } : {}),
      };
    }).then((saved) => {
      // The icon came back: say so and keep Undo available to try again.
      if (!saved) setArrival({ path, message: "Couldn't remove it from the Desktop." });
    });
  }, [arrival, update]);

  const markOpened = useCallback((path: string) => {
    if (!state) return;
    void update((latest) => {
      const meta = latest.desktopExtras.iconMeta[path];
      const openedAt = new Date(now()).toISOString();
      return { desktopExtras: { iconMeta: { [path]: { addedAt: meta?.addedAt ?? openedAt, openedAt } } } };
    });
  }, [now, state, update]);

  const hasBadge = useCallback((path: string) => state?.desktopExtras.iconMeta[path]?.badge === "new", [state]);

  return { arrival, undo, dismiss: () => setArrival(null), markOpened, hasBadge };
}
