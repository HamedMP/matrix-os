import { create } from "zustand";

/**
 * Connection state of every live pane (Figma 3f.3 Reconnecting, 3f.4 Computer offline).
 * A pane that loses its computer keeps its screen and retries by itself; after a few failed tries
 * it reads as offline (the card over the pane) but keeps retrying at the slow interval.
 */
export type PaneLink = "reconnecting" | "offline";

export interface PaneLinkState {
  link: PaneLink;
  computer: string;
  /** When the pane last received output (ms since epoch), for "Last update 14:02". */
  lastAt: number | null;
}

/** Failed tries before a pane reads as offline instead of reconnecting. */
export const OFFLINE_AFTER = 4;
const MAX_DELAY_MS = 15_000;

/** 1 s, 2 s, 4 s, 8 s, then every 15 s. */
export function retryDelay(failures: number): number {
  return Math.min(MAX_DELAY_MS, 1000 * 2 ** Math.max(0, failures - 1));
}

export function linkAfter(failures: number, computerOffline: boolean): PaneLink {
  return computerOffline || failures >= OFFLINE_AFTER ? "offline" : "reconnecting";
}

interface LinksStore {
  panes: Record<string, PaneLinkState>;
  set(paneId: string, state: PaneLinkState | null): void;
}

export const useLinks = create<LinksStore>((set) => ({
  panes: {},
  set: (paneId, state) => set((current) => {
    if (!state) {
      if (!(paneId in current.panes)) return current;
      const { [paneId]: _gone, ...rest } = current.panes;
      return { panes: rest };
    }
    const previous = current.panes[paneId];
    if (previous && previous.link === state.link && previous.computer === state.computer && previous.lastAt === state.lastAt) return current;
    return { panes: { ...current.panes, [paneId]: state } };
  }),
}));

/** "Retry now": every pane registers how to try again at once. Bounded by the live panes. */
const retries = new Map<string, () => void>();
export function registerRetry(paneId: string, retry: () => void): () => void {
  retries.set(paneId, retry);
  return () => { if (retries.get(paneId) === retry) retries.delete(paneId); };
}
export function retryPanes(paneIds: readonly string[]): void {
  for (const id of paneIds) retries.get(id)?.();
}

/** "14:02" in the person's clock. */
export function clockTime(at: number | null): string {
  if (at === null) return "";
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}
