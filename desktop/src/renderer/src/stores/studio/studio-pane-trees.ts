import { create } from "zustand";
import type { PaneTab } from "@matrix-os/ui/terminal-pane-tree";

/** Studio tabs whose panes are remembered; the least recently changed goes first. */
export const MAX_STUDIO_PANE_TREES = 64;

export interface StudioPaneTree {
  /** The terminal the Studio tab opened with; a tab reused for another terminal starts over. */
  origin: string;
  tab: PaneTab;
}

interface StudioPaneTreesState {
  trees: Record<string, StudioPaneTree>;
  /** Studio tab ids, least recently changed first. */
  order: string[];
  save(tabId: string, tree: StudioPaneTree): void;
  /** L10.2 "Open to the side": a terminal for Studio tab `tabId` to show beside its focused pane; that tab clears it. */
  besideRequest: { tabId: string; terminal: string } | null;
  requestBeside(tabId: string, terminal: string): void;
  clearBeside(): void;
}

/**
 * Each Studio terminal tab's client-side panes (spec 2706 "Panes"), kept here so they survive a Desktop ↔
 * Studio switch that remounts the tab. In memory only, and bounded.
 */
export const useStudioPaneTrees = create<StudioPaneTreesState>()((set) => ({
  trees: {},
  order: [],
  besideRequest: null,
  requestBeside: (tabId, terminal) => set({ besideRequest: { tabId, terminal } }),
  clearBeside: () => set({ besideRequest: null }),
  save: (tabId, tree) => set((state) => {
    const order = [...state.order.filter((id) => id !== tabId), tabId];
    const trees = { ...state.trees, [tabId]: tree };
    while (order.length > MAX_STUDIO_PANE_TREES) delete trees[order.shift()!];
    return { trees, order };
  }),
}));
