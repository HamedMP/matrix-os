import {
  BROWSER_TABS_MAX,
  BrowserTabsStateSchema,
  type BrowserTab,
  type BrowserTabMode,
  type BrowserTabsState,
} from "@matrix-os/contracts";
import { randomUUID } from "../random-uuid";

/** The Browser app's tabs (B-1): pure, capped at 50, and Zod-validated on load. */

export const EMPTY_BROWSER_TABS: BrowserTabsState = Object.freeze({ version: 1, tabs: [], activeTabId: null, lastComputerId: null }) as BrowserTabsState;

export function newBrowserTabId(): string {
  return `bt_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

export type BrowserTabsAction =
  | { kind: "open"; tabId: string; computerId: string; mode: BrowserTabMode; url: string }
  | { kind: "close"; tabId: string }
  | { kind: "activate"; tabId: string }
  | { kind: "navigate"; tabId: string; url: string; title?: string }
  | { kind: "move"; tabId: string; computerId: string; mode: BrowserTabMode };

function streamedTabOn(state: BrowserTabsState, computerId: string): BrowserTab | undefined {
  return state.tabs.find((tab) => tab.mode === "streamed" && tab.computerId === computerId);
}

export function reduceBrowserTabs(state: BrowserTabsState, action: BrowserTabsAction): BrowserTabsState {
  switch (action.kind) {
    case "open": {
      // One streamed browser per computer, so one streamed tab: a second would show the same page.
      const streaming = action.mode === "streamed" ? streamedTabOn(state, action.computerId) : undefined;
      if (streaming) return { ...state, activeTabId: streaming.tabId, lastComputerId: action.computerId };
      const tab: BrowserTab = { tabId: action.tabId, computerId: action.computerId, mode: action.mode, url: action.url };
      // At the cap the oldest inactive tab gives way, so opening never fails.
      let kept = state.tabs;
      while (kept.length >= BROWSER_TABS_MAX) {
        const victim = kept.find((candidate) => candidate.tabId !== state.activeTabId) ?? kept[0]!;
        kept = kept.filter((candidate) => candidate !== victim);
      }
      return { ...state, tabs: [...kept, tab], activeTabId: tab.tabId, lastComputerId: action.computerId };
    }
    case "close": {
      const index = state.tabs.findIndex((tab) => tab.tabId === action.tabId);
      if (index === -1) return state;
      const tabs = state.tabs.filter((tab) => tab.tabId !== action.tabId);
      const activeTabId = state.activeTabId === action.tabId
        ? (tabs[Math.min(index, tabs.length - 1)]?.tabId ?? null)
        : state.activeTabId;
      return { ...state, tabs, activeTabId };
    }
    case "activate":
      return state.tabs.some((tab) => tab.tabId === action.tabId) ? { ...state, activeTabId: action.tabId } : state;
    case "navigate":
      return {
        ...state,
        tabs: state.tabs.map((tab) => tab.tabId === action.tabId ? { ...tab, url: action.url, ...(action.title ? { title: action.title } : {}) } : tab),
      };
    case "move": {
      const streaming = action.mode === "streamed" ? streamedTabOn(state, action.computerId) : undefined;
      if (streaming && streaming.tabId !== action.tabId) {
        // That computer already streams in another tab: this one joins it.
        return { ...state, lastComputerId: action.computerId, tabs: state.tabs.filter((tab) => tab.tabId !== action.tabId), activeTabId: streaming.tabId };
      }
      return {
        ...state,
        lastComputerId: action.computerId,
        tabs: state.tabs.map((tab) => tab.tabId === action.tabId ? { ...tab, computerId: action.computerId, mode: action.mode } : tab),
      };
    }
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/** Reads persisted tabs; anything invalid starts fresh instead of failing the app. */
export function parseBrowserTabs(raw: unknown): BrowserTabsState {
  const parsed = BrowserTabsStateSchema.safeParse(raw);
  if (!parsed.success) return EMPTY_BROWSER_TABS;
  const state = parsed.data;
  const activeTabId = state.tabs.some((tab) => tab.tabId === state.activeTabId) ? state.activeTabId : state.tabs.at(-1)?.tabId ?? null;
  return { ...state, activeTabId };
}

export function browserTabTitle(tab: BrowserTab): string {
  if (tab.title) return tab.title;
  if (!tab.url) return "New tab";
  try {
    return new URL(tab.url).host || tab.url;
  } catch (error: unknown) {
    if (error instanceof TypeError) return tab.url;
    throw error;
  }
}
