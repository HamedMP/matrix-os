import {
  STUDIO_MAX_CLOSED_TABS, STUDIO_MAX_OPEN_TABS, studioRefComputerId, studioTabKey,
  type StudioTabEntry, type StudioTabRef, type StudioTabsPrefsV1,
} from "@matrix-os/contracts/studio";

export type TabPlacement = "tab" | "split_right" | "split_below";

export interface OpenTabRequest {
  ref: StudioTabRef;
  title: string;
  placement?: TabPlacement;
  /** false opens in the background without stealing focus. */
  focus?: boolean;
}

export type TabsState = StudioTabsPrefsV1;

export type TabsResult = { state: TabsState; tabId: string | null; error?: "tab-limit" };

function findByRef(state: TabsState, ref: StudioTabRef): StudioTabEntry | undefined {
  const key = studioTabKey(ref);
  return state.open.find((tab) => studioTabKey(tab.ref) === key);
}

/** Opening a row focuses its existing tab (R10); otherwise appends, refusing past 50 open tabs. */
export function openTab(state: TabsState, request: OpenTabRequest, newId: () => string): TabsResult {
  const focus = request.focus ?? true;
  const split = request.placement === "split_right" || request.placement === "split_below";
  const existing = findByRef(state, request.ref);
  if (existing) {
    return {
      state: {
        ...state,
        activeId: focus && !split ? existing.id : state.activeId,
        splitId: split ? existing.id : state.splitId,
        open: state.open.map((tab) => (tab.id === existing.id && tab.background && focus ? { ...tab, background: false } : tab)),
      },
      tabId: existing.id,
    };
  }
  if (state.open.length >= STUDIO_MAX_OPEN_TABS) return { state, tabId: null, error: "tab-limit" };
  const tab: StudioTabEntry = { id: newId(), ref: request.ref, title: request.title.slice(0, 120) };
  const activeIndex = state.open.findIndex((t) => t.id === state.activeId);
  const open = [...state.open];
  open.splice(activeIndex >= 0 ? activeIndex + 1 : open.length, 0, tab);
  return {
    state: {
      ...state,
      open,
      activeId: focus && !split ? tab.id : state.activeId ?? tab.id,
      splitId: split ? tab.id : state.splitId,
    },
    tabId: tab.id,
  };
}

/** ⌘W: closes into the reopen history (≤20); focus moves to the right neighbour, else the left. */
export function closeTab(state: TabsState, id: string): TabsState {
  const index = state.open.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const closedTab = state.open[index]!;
  const open = state.open.filter((tab) => tab.id !== id);
  const closed = [closedTab, ...state.closed.filter((tab) => studioTabKey(tab.ref) !== studioTabKey(closedTab.ref))].slice(0, STUDIO_MAX_CLOSED_TABS);
  const neighbour = open[index] ?? open[index - 1] ?? null;
  const activeId = state.activeId === id ? (neighbour?.id ?? null) : state.activeId;
  const splitId = state.splitId === id || state.splitId === activeId ? null : state.splitId;
  return { ...state, open, closed, activeId, splitId };
}

/** ⌘⇧T: reopens the most recently closed tab, or focuses it if it is already open again. */
export function reopenTab(state: TabsState, newId: () => string): TabsResult {
  const [last, ...rest] = state.closed;
  if (!last) return { state, tabId: null };
  const result = openTab({ ...state, closed: rest }, { ref: last.ref, title: last.title }, () => (state.open.some((t) => t.id === last.id) ? newId() : last.id));
  return result.error ? { ...result, state } : result;
}

export function activateTab(state: TabsState, id: string): TabsState {
  if (!state.open.some((tab) => tab.id === id) || state.activeId === id) return state;
  return { ...state, activeId: id, splitId: state.splitId === id ? null : state.splitId };
}

/** ⌘1–8 pick by position; ⌘9 is always the last tab. */
export function activateTabByNumber(state: TabsState, n: number): TabsState {
  if (n < 1 || n > 9 || state.open.length === 0) return state;
  const tab = n === 9 ? state.open[state.open.length - 1] : state.open[n - 1];
  return tab ? activateTab(state, tab.id) : state;
}

export function moveTab(state: TabsState, id: string, toIndex: number): TabsState {
  const from = state.open.findIndex((tab) => tab.id === id);
  if (from < 0) return state;
  const open = [...state.open];
  const [tab] = open.splice(from, 1);
  open.splice(Math.max(0, Math.min(open.length, toIndex)), 0, tab!);
  return { ...state, open };
}

export function renameTab(state: TabsState, id: string, title: string): TabsState {
  return { ...state, open: state.open.map((tab) => (tab.id === id ? { ...tab, title: title.slice(0, 120) } : tab)) };
}

/** Drops every tab on a computer (sign-out, computer removed); they stay in the reopen history. */
export function dropComputerTabs(state: TabsState, computerId: string): TabsState {
  let next = state;
  // A shared tab is on no computer of the owner's, so removing a computer never closes it.
  for (const tab of state.open) if (studioRefComputerId(tab.ref) === computerId) next = closeTab(next, tab.id);
  return next;
}

export function activeTab(state: TabsState): StudioTabEntry | null {
  return state.open.find((tab) => tab.id === state.activeId) ?? null;
}
