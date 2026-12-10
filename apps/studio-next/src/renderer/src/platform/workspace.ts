import { create } from "zustand";
import type { Tab } from "./feature";
import { launchParams } from "./launch";
import { debouncedWriter, readPersisted } from "./persist";
import { clampSidebarWidth, restoreSidebarWidth, SIDEBAR_WIDTH } from "./sidebar-width";

/** Shell layout state: which rail destination, which tabs, which panels. Serializable on purpose. */
interface WorkspaceState {
  rail: string;
  tabs: Tab[];
  activeTabId: string | null;
  /** The tab each rail destination last showed: leaving a page and coming back returns to it (Studio returns to the work). */
  railTabs: Record<string, string | null>;
  sidebarOpen: boolean;
  /** The sidebar column's width in px (the drag handle on its right edge); kept while the sidebar is hidden. */
  sidebarWidth: number;
  rightPanel: string | null;
  /** The right-panel tab last shown; opening the panel without naming one returns to it. */
  lastRightPanel: string | null;
  paletteOpen: boolean;
  /** "computers": the palette lists computers to switch to (⌘⇧C). */
  paletteMode: "all" | "computers";
  shortcutsOpen: boolean;
  /** Recently closed tabs, newest first (⌘⇧T reopens). */
  closed: Tab[];
  /** Recently shown tabs, newest first (the palette's "Recent"). Survives closing the tab. */
  recent: Tab[];
  /** Goes to a rail destination and shows the tab it last showed (none: its home). */
  setRail(featureId: string): void;
  /** The rail's page itself: its home, with no tab in front (clicking the active rail item). */
  showRailHome(featureId: string): void;
  openTab(tab: Omit<Tab, "id"> & { id?: string }): string;
  closeTab(id: string): void;
  /** Reopens the newest closed tab `canReopen` accepts (its surface says whether the session still exists). */
  reopenClosed(canReopen?: (tab: Tab) => boolean): string | null;
  activateTab(id: string): void;
  moveActive(delta: 1 | -1): void;
  updateTab(id: string, patch: Partial<Omit<Tab, "id">>): void;
  toggleSidebar(): void;
  /** Clamped to 220-480 px. */
  setSidebarWidth(width: number): void;
  toggleRightPanel(panelId?: string): void;
  /** Shows that right-panel tab (a click in the strip), never closing the panel. */
  showRightPanel(panelId: string): void;
  setPaletteOpen(open: boolean, mode?: "all" | "computers"): void;
  setShortcutsOpen(open: boolean): void;
}

const MAX_TABS = 64;
const MAX_CLOSED = 20;
const MAX_RECENT = 20;
let counter = 0;

/**
 * Rail destinations whose page replaces the main card (Agents, Schedules, Settings, Tasks). A tab
 * opened while one is showing would be hidden under it, so opening a tab goes back to Studio.
 */
let takeoverRails = new Set<string>();
export function configureTakeoverRails(ids: readonly string[]): void {
  takeoverRails = new Set(ids);
}
const MAX_RAIL_TABS = 32;

// ---- restore (session restore, Figma 17.8): the last window's tabs, rail and panels ----------

const SAVE_KEY = "workspace.v1";
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const KIND = /^[a-z0-9._-]{1,64}$/;
const STATUSES = new Set(["idle", "working", "needs-you", "done", "failed", "offline"]);

/** One saved tab, or null when it doesn't look like something the shell wrote. */
export function restoreTab(value: unknown): Tab | null {
  if (!value || typeof value !== "object") return null;
  const tab = value as Record<string, unknown>;
  if (typeof tab.id !== "string" || !ID.test(tab.id)) return null;
  if (typeof tab.kind !== "string" || !KIND.test(tab.kind)) return null;
  if (typeof tab.title !== "string" || tab.title.length > 200) return null;
  if (tab.computer !== null && (typeof tab.computer !== "string" || !ID.test(tab.computer))) return null;
  if (!tab.params || typeof tab.params !== "object" || Array.isArray(tab.params)) return null;
  const params: Tab["params"] = {};
  const entries = Object.entries(tab.params as Record<string, unknown>);
  if (entries.length > 32) return null;
  for (const [key, param] of entries) {
    if (key.length > 64) return null;
    if (param === null || typeof param === "boolean" || (typeof param === "number" && Number.isFinite(param))) params[key] = param;
    else if (typeof param === "string" && param.length <= 4096) params[key] = param;
    else return null;
  }
  // Design-fixture tabs belong to a capture, never to a real session.
  if (params.fixture === true) return null;
  return {
    id: tab.id,
    kind: tab.kind,
    title: tab.title,
    computer: tab.computer,
    // A restored tab's live state comes back from its surface; only "idle"-like states are kept.
    ...(typeof tab.status === "string" && STATUSES.has(tab.status) ? { status: tab.status as NonNullable<Tab["status"]> } : {}),
    params,
  };
}

const restoreTabs = (value: unknown, cap: number): Tab[] =>
  (Array.isArray(value) ? value.slice(0, cap) : []).map(restoreTab).filter((tab): tab is Tab => tab !== null);

export interface SavedWorkspace {
  rail: string;
  tabs: Tab[];
  activeTabId: string | null;
  sidebarOpen: boolean;
  sidebarWidth?: number;
  rightPanel: string | null;
  lastRightPanel?: string | null;
  closed: Tab[];
  recent: Tab[];
}

/** Validates a saved workspace. Unknown or broken parts fall back to defaults; nothing throws. */
export function restoreWorkspace(value: unknown): Partial<SavedWorkspace> {
  if (!value || typeof value !== "object") return {};
  const saved = value as Record<string, unknown>;
  const out: Partial<SavedWorkspace> = {};
  if (typeof saved.rail === "string" && KIND.test(saved.rail)) out.rail = saved.rail;
  const tabs = restoreTabs(saved.tabs, MAX_TABS);
  const seen = new Set<string>();
  out.tabs = tabs.filter((tab) => (seen.has(tab.id) ? false : (seen.add(tab.id), true)));
  out.activeTabId = typeof saved.activeTabId === "string" && out.tabs.some((tab) => tab.id === saved.activeTabId)
    ? saved.activeTabId
    : out.tabs[0]?.id ?? null;
  if (typeof saved.sidebarOpen === "boolean") out.sidebarOpen = saved.sidebarOpen;
  const sidebarWidth = restoreSidebarWidth(saved.sidebarWidth);
  if (sidebarWidth !== undefined) out.sidebarWidth = sidebarWidth;
  out.rightPanel = typeof saved.rightPanel === "string" && KIND.test(saved.rightPanel) ? saved.rightPanel : null;
  out.lastRightPanel = typeof saved.lastRightPanel === "string" && KIND.test(saved.lastRightPanel) ? saved.lastRightPanel : null;
  out.closed = restoreTabs(saved.closed, MAX_CLOSED);
  out.recent = restoreTabs(saved.recent, MAX_RECENT);
  return out;
}

/** Captures and deep links (?fixture, ?rail, ?panel) start clean and never overwrite the real session. */
const restoring = !launchParams.fixture && !launchParams.rail && !launchParams.panel;
const restored: Partial<SavedWorkspace> = restoring ? restoreWorkspace(readPersisted(SAVE_KEY)) : {};

const pushRecent = (recent: readonly Tab[], tab: Tab | undefined): Tab[] =>
  tab ? [tab, ...recent.filter((entry) => entry.id !== tab.id)].slice(0, MAX_RECENT) : [...recent];

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  rail: launchParams.rail ?? restored.rail ?? "studio",
  tabs: restored.tabs ?? [],
  activeTabId: restored.activeTabId ?? null,
  railTabs: {},
  sidebarOpen: restored.sidebarOpen ?? true,
  sidebarWidth: restored.sidebarWidth ?? SIDEBAR_WIDTH.default,
  rightPanel: launchParams.panel ?? restored.rightPanel ?? null,
  lastRightPanel: launchParams.panel ?? restored.lastRightPanel ?? restored.rightPanel ?? null,
  paletteOpen: false,
  paletteMode: "all",
  shortcutsOpen: false,
  closed: restored.closed ?? [],
  recent: restored.recent ?? [],
  setRail(featureId) {
    const { rail, activeTabId, railTabs, tabs } = get();
    if (featureId === rail) { set({ sidebarOpen: true }); return; }
    const remembered = railTabs[featureId] ?? null;
    const entries = Object.entries({ ...railTabs, [rail]: activeTabId }).slice(-MAX_RAIL_TABS);
    set({
      rail: featureId,
      activeTabId: remembered && tabs.some((tab) => tab.id === remembered) ? remembered : null,
      railTabs: Object.fromEntries(entries),
      sidebarOpen: true,
    });
  },
  showRailHome(featureId) {
    if (featureId !== get().rail) get().setRail(featureId);
    set({ activeTabId: null, sidebarOpen: true });
  },
  openTab(input) {
    const id = input.id ?? `tab-${Date.now().toString(36)}-${++counter}`;
    if (takeoverRails.has(get().rail)) get().setRail("studio");
    const existing = get().tabs.find((tab) => tab.id === id);
    if (existing) {
      set({ activeTabId: id, recent: pushRecent(get().recent, existing) });
      return id;
    }
    // Oldest inactive tabs drop first when the cap is hit; their sessions keep running on the computer.
    const tab = { ...input, id };
    const tabs = [...get().tabs, tab];
    if (tabs.length > MAX_TABS) tabs.splice(0, tabs.length - MAX_TABS);
    set({ tabs, activeTabId: id, recent: pushRecent(get().recent, tab), closed: get().closed.filter((entry) => entry.id !== id) });
    return id;
  },
  closeTab(id) {
    const { tabs, activeTabId, closed } = get();
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index === -1) return;
    const next = tabs.filter((tab) => tab.id !== id);
    const neighbour = next[Math.min(index, next.length - 1)] ?? null;
    set({
      tabs: next,
      activeTabId: activeTabId === id ? neighbour?.id ?? null : activeTabId,
      closed: [tabs[index]!, ...closed.filter((tab) => tab.id !== id)].slice(0, MAX_CLOSED),
    });
  },
  reopenClosed(canReopen = () => true) {
    const closed = get().closed;
    const at = closed.findIndex((tab) => canReopen(tab));
    // Tabs whose session is gone (an ended terminal) are dropped on the way, newest first.
    if (at === -1) {
      set({ closed: [] });
      return null;
    }
    set({ closed: closed.slice(at + 1) });
    return get().openTab(closed[at]!);
  },
  activateTab(id) {
    const tab = get().tabs.find((candidate) => candidate.id === id);
    if (!tab) return;
    if (takeoverRails.has(get().rail)) get().setRail("studio");
    set({ activeTabId: id, recent: pushRecent(get().recent, tab) });
  },
  moveActive(delta) {
    const { tabs, activeTabId } = get();
    if (tabs.length === 0) return;
    const at = tabs.findIndex((tab) => tab.id === activeTabId);
    const next = tabs[(at + delta + tabs.length) % tabs.length];
    if (next) get().activateTab(next.id);
  },
  updateTab(id, patch) {
    const tabs = get().tabs;
    const at = tabs.findIndex((tab) => tab.id === id);
    if (at === -1) return;
    const current = tabs[at]!;
    // Skip no-op patches: a surface reporting the same status every frame must not re-render the shell.
    if ((Object.keys(patch) as (keyof typeof patch)[]).every((key) => Object.is(current[key], patch[key]))) return;
    const next = [...tabs];
    next[at] = { ...current, ...patch };
    set({ tabs: next, recent: get().recent.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)) });
  },
  toggleSidebar() {
    set({ sidebarOpen: !get().sidebarOpen });
  },
  setSidebarWidth(width) {
    const next = clampSidebarWidth(width);
    if (next !== get().sidebarWidth) set({ sidebarWidth: next });
  },
  toggleRightPanel(panelId) {
    const current = get().rightPanel;
    // No id (⌘J, the tab bar button): the tab you picked last, else Files (3b.14).
    const target = panelId ?? get().lastRightPanel ?? "default";
    const next = current === target || (panelId === undefined && current) ? null : target;
    set({ rightPanel: next, ...(next ? { lastRightPanel: next } : {}) });
  },
  showRightPanel(panelId) {
    set({ rightPanel: panelId, lastRightPanel: panelId });
  },
  setPaletteOpen(open, mode = "all") {
    set({ paletteOpen: open, paletteMode: mode, ...(open ? { shortcutsOpen: false } : {}) });
  },
  setShortcutsOpen(open) {
    set({ shortcutsOpen: open, ...(open ? { paletteOpen: false } : {}) });
  },
}));

export const selectActiveTab = (state: WorkspaceState): Tab | null =>
  state.tabs.find((tab) => tab.id === state.activeTabId) ?? null;

// ---- Back (titlebar ←): where you were before, across rail destinations and tabs --------------

interface Place { rail: string; activeTabId: string | null }
const MAX_HISTORY = 50;
const history: Place[] = [];
let going = false;
let here: Place = { rail: useWorkspace.getState().rail, activeTabId: useWorkspace.getState().activeTabId };

useWorkspace.subscribe((state) => {
  if (state.rail === here.rail && state.activeTabId === here.activeTabId) return;
  if (!going) {
    history.push(here);
    if (history.length > MAX_HISTORY) history.shift();
  }
  here = { rail: state.rail, activeTabId: state.activeTabId };
});

export const canGoBack = (): boolean => history.length > 0;

/** Returns to the previous place, skipping tabs that have closed since. False when there is nowhere to go. */
export function goBack(): boolean {
  const state = useWorkspace.getState();
  while (history.length) {
    const place = history.pop()!;
    const tabGone = place.activeTabId !== null && !state.tabs.some((tab) => tab.id === place.activeTabId);
    if (tabGone || (place.rail === here.rail && place.activeTabId === here.activeTabId)) continue;
    going = true;
    try {
      useWorkspace.setState({ rail: place.rail, activeTabId: place.activeTabId, sidebarOpen: true });
    } finally {
      going = false;
    }
    return true;
  }
  return false;
}

if (restoring && typeof window !== "undefined") {
  const save = debouncedWriter(SAVE_KEY);
  let previous: SavedWorkspace | null = null;
  useWorkspace.subscribe((state) => {
    const next: SavedWorkspace = {
      rail: state.rail, tabs: state.tabs, activeTabId: state.activeTabId, sidebarOpen: state.sidebarOpen, sidebarWidth: state.sidebarWidth,
      rightPanel: state.rightPanel, lastRightPanel: state.lastRightPanel, closed: state.closed, recent: state.recent,
    };
    if (previous && (Object.keys(next) as (keyof SavedWorkspace)[]).every((key) => previous![key] === next[key])) return;
    previous = next;
    save(next);
  });
}
