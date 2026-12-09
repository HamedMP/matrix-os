import { create } from "zustand";
import type { Tab } from "./feature";
import { launchParams } from "./launch";

/** Shell layout state: which rail destination, which tabs, which panels. Serializable on purpose. */
interface WorkspaceState {
  rail: string;
  tabs: Tab[];
  activeTabId: string | null;
  sidebarOpen: boolean;
  rightPanel: string | null;
  paletteOpen: boolean;
  setRail(featureId: string): void;
  openTab(tab: Omit<Tab, "id"> & { id?: string }): string;
  closeTab(id: string): void;
  activateTab(id: string): void;
  moveActive(delta: 1 | -1): void;
  updateTab(id: string, patch: Partial<Omit<Tab, "id">>): void;
  toggleSidebar(): void;
  toggleRightPanel(panelId?: string): void;
  setPaletteOpen(open: boolean): void;
}

const MAX_TABS = 64;
let counter = 0;

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  rail: launchParams.rail ?? "studio",
  tabs: [],
  activeTabId: null,
  sidebarOpen: true,
  rightPanel: launchParams.panel ?? null,
  paletteOpen: false,
  setRail(featureId) {
    set({ rail: featureId, sidebarOpen: true });
  },
  openTab(input) {
    const id = input.id ?? `tab-${Date.now().toString(36)}-${++counter}`;
    const existing = get().tabs.find((tab) => tab.id === id);
    if (existing) {
      set({ activeTabId: id });
      return id;
    }
    // Oldest inactive tabs drop first when the cap is hit; their sessions keep running on the computer.
    const tabs = [...get().tabs, { ...input, id }];
    if (tabs.length > MAX_TABS) tabs.splice(0, tabs.length - MAX_TABS);
    set({ tabs, activeTabId: id });
    return id;
  },
  closeTab(id) {
    const { tabs, activeTabId } = get();
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index === -1) return;
    const next = tabs.filter((tab) => tab.id !== id);
    const neighbour = next[Math.min(index, next.length - 1)] ?? null;
    set({ tabs: next, activeTabId: activeTabId === id ? neighbour?.id ?? null : activeTabId });
  },
  activateTab(id) {
    if (get().tabs.some((tab) => tab.id === id)) set({ activeTabId: id });
  },
  moveActive(delta) {
    const { tabs, activeTabId } = get();
    if (tabs.length === 0) return;
    const at = tabs.findIndex((tab) => tab.id === activeTabId);
    const next = tabs[(at + delta + tabs.length) % tabs.length];
    if (next) set({ activeTabId: next.id });
  },
  updateTab(id, patch) {
    set({ tabs: get().tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)) });
  },
  toggleSidebar() {
    set({ sidebarOpen: !get().sidebarOpen });
  },
  toggleRightPanel(panelId) {
    const current = get().rightPanel;
    const target = panelId ?? "default";
    set({ rightPanel: current === target || (panelId === undefined && current) ? null : target });
  },
  setPaletteOpen(open) {
    set({ paletteOpen: open });
  },
}));

export const selectActiveTab = (state: WorkspaceState): Tab | null =>
  state.tabs.find((tab) => tab.id === state.activeTabId) ?? null;
