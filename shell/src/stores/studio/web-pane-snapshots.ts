import { create } from "zustand";
import type { SidebarSplitSource } from "@matrix-os/ui/studio/model";

/** Terminal windows that publish a snapshot, and splits listed in all; the least recently changed goes first. */
export const MAX_PANE_SNAPSHOT_WINDOWS = 32;
export const MAX_PANE_SNAPSHOT_SPLITS = 64;

export interface WebFocusedPane {
  terminalRef: string;
  cwd: string;
}

interface WebPaneSnapshotsState {
  /** Per Terminal window instance: its tabs that the user split (two or more panes with a terminal). */
  windows: Record<string, readonly SidebarSplitSource[]>;
  order: string[];
  focusedPanes: Record<string, WebFocusedPane | null>;
  publish(instance: string, splits: readonly SidebarSplitSource[], focused?: WebFocusedPane | null): void;
  clear(instance: string): void;
}

const sameSplits = (a: readonly SidebarSplitSource[] | undefined, b: readonly SidebarSplitSource[]) =>
  a !== undefined && JSON.stringify(a) === JSON.stringify(b);

/**
 * Sidebar option A slice 2: a read-only copy of the Web Terminal windows' pane trees (TerminalApp keeps them in local
 * state), so the Studio sidebar can show a split terminal with its panes. In memory only, bounded, no network.
 */
export const useWebPaneSnapshots = create<WebPaneSnapshotsState>()((set) => ({
  windows: {},
  order: [],
  focusedPanes: {},
  publish: (instance, splits, focused = null) => set((state) => {
    const previous = state.focusedPanes[instance];
    const sameFocus = previous?.terminalRef === focused?.terminalRef && previous?.cwd === focused?.cwd;
    const sameLayout = sameSplits(state.windows[instance], splits);
    if (sameLayout && sameFocus) return state;
    const focusedPanes = { ...state.focusedPanes, [instance]: focused };
    if (sameLayout) return { focusedPanes };
    const order = [...state.order.filter((id) => id !== instance), instance];
    const windows = { ...state.windows, [instance]: splits.slice(0, MAX_PANE_SNAPSHOT_SPLITS) };
    while (order.length > MAX_PANE_SNAPSHOT_WINDOWS) {
      const oldest = order.shift()!;
      delete windows[oldest];
      delete focusedPanes[oldest];
    }
    return { windows, order, focusedPanes };
  }),
  clear: (instance) => set((state) => {
    if (!(instance in state.windows)) return state;
    const windows = { ...state.windows };
    const focusedPanes = { ...state.focusedPanes };
    delete windows[instance];
    delete focusedPanes[instance];
    return { windows, focusedPanes, order: state.order.filter((id) => id !== instance) };
  }),
}));

/** Every published split, newest window last, capped. */
export function allWebPaneSplits(windows: Readonly<Record<string, readonly SidebarSplitSource[]>>, order: readonly string[]): SidebarSplitSource[] {
  return order.flatMap((id) => windows[id] ?? []).slice(0, MAX_PANE_SNAPSHOT_SPLITS);
}
