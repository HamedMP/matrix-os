"use client";

import { useCallback, useState } from "react";
import { DEFAULT_RABBIT_PLACEMENT, parseRabbitPlacement, type MatrixAgentView, type RabbitPlacement } from "./placement.js";

/** Synchronous, per-device storage; Web and Electron both pass their renderer localStorage. */
export interface RabbitPlacementStorage {
  read(key: string): string | null;
  write(key: string, value: string): void;
}

export function rabbitPlacementKey(view: MatrixAgentView): string {
  return `matrix:agent-rabbit:v1:${view}`;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

export const browserRabbitPlacementStorage: RabbitPlacementStorage = {
  read(key) {
    try { return typeof window === "undefined" ? null : window.localStorage.getItem(key); } catch (error: unknown) {
      console.warn("[matrix-agent] placement read failed:", errorName(error));
      return null;
    }
  },
  write(key, value) {
    try { window.localStorage.setItem(key, value); } catch (error: unknown) {
      console.warn("[matrix-agent] placement write failed:", errorName(error));
    }
  },
};

export function loadRabbitPlacement(view: MatrixAgentView, storage: RabbitPlacementStorage = browserRabbitPlacementStorage): RabbitPlacement {
  const raw = storage.read(rabbitPlacementKey(view));
  if (!raw || raw.length > 512) return DEFAULT_RABBIT_PLACEMENT;
  try {
    return parseRabbitPlacement(JSON.parse(raw));
  } catch (error: unknown) {
    console.warn("[matrix-agent] stored placement unreadable:", errorName(error));
    return DEFAULT_RABBIT_PLACEMENT;
  }
}

export function saveRabbitPlacement(view: MatrixAgentView, placement: RabbitPlacement, storage: RabbitPlacementStorage = browserRabbitPlacementStorage): void {
  storage.write(rabbitPlacementKey(view), JSON.stringify(placement));
}

/** One placement per view (Studio, Desktop, Canvas); saving is local and synchronous. */
export function useRabbitPlacement(view: MatrixAgentView, storage: RabbitPlacementStorage = browserRabbitPlacementStorage): [RabbitPlacement, (next: RabbitPlacement) => void] {
  const [state, setState] = useState(() => ({ view, placement: loadRabbitPlacement(view, storage) }));
  // A view switch reads that view's own spot during render, so no frame shows the old one.
  const current = state.view === view ? state.placement : loadRabbitPlacement(view, storage);
  if (state.view !== view) setState({ view, placement: current });
  const update = useCallback((next: RabbitPlacement) => {
    saveRabbitPlacement(view, next, storage);
    setState({ view, placement: next });
  }, [storage, view]);
  return [current, update];
}
