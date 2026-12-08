import type { ShortcutActionId } from "@matrix-os/contracts/keyboard-shortcuts";
import { create } from "zustand";
import { useTabs, type Tab } from "../../stores/tabs";
import { closeApp, focusApp } from "../desktop-shell/app-switching";

const MAX_HIDDEN = 50;

interface StudioTabsView {
  /** Tabs that cannot be closed (Chat, Files) hide from the Studio strip instead; focusing one shows it again. */
  hidden: string[];
  mounted: boolean;
  setMounted(mounted: boolean): void;
  hide(id: string): void;
  show(id: string): void;
}

export const useStudioTabsView = create<StudioTabsView>()((set) => ({
  hidden: [],
  mounted: false,
  setMounted: (mounted) => set({ mounted }),
  hide: (id) => set((state) => (state.hidden.includes(id) ? state : { hidden: [...state.hidden, id].slice(-MAX_HIDDEN) })),
  show: (id) => set((state) => (state.hidden.includes(id) ? { hidden: state.hidden.filter((h) => h !== id) } : state)),
}));

export function visibleStudioTabs(tabs: readonly Tab[], hidden: readonly string[]): Tab[] {
  return tabs.filter((tab) => !hidden.includes(tab.id));
}

/** ⌘W in Studio: closes into the shared closed-app history, so ⌘⇧T reopens it in any view. */
export function closeStudioTab(id: string): void {
  const tab = useTabs.getState().tabs.find((candidate) => candidate.id === id);
  if (!tab) return;
  if (!tab.closable) useStudioTabsView.getState().hide(id);
  closeApp(tab);
  const remaining = visibleStudioTabs(useTabs.getState().tabs, useStudioTabsView.getState().hidden);
  const active = useTabs.getState().activeTabId;
  if (!active || !remaining.some((t) => t.id === active)) {
    const next = remaining.at(-1);
    if (next) focusApp(next.id);
  }
}

export function activateStudioTab(id: string): void {
  useStudioTabsView.getState().show(id);
  focusApp(id);
}

/** ⌘1–8 by position, ⌘9 the last tab, over the tabs the Studio strip shows. */
export function activateStudioTabByNumber(n: number): void {
  const tabs = visibleStudioTabs(useTabs.getState().tabs, useStudioTabsView.getState().hidden);
  const tab = n === 9 ? tabs.at(-1) : tabs[n - 1];
  if (tab) activateStudioTab(tab.id);
}

/**
 * Studio's take on main-process shortcut actions while Studio is on screen. Returns true when handled;
 * everything else falls through to the Desktop handler (palette, settings, reopen, terminal focus).
 */
export function runStudioShortcut(id: ShortcutActionId): boolean {
  if (!useStudioTabsView.getState().mounted) return false;
  const switchMatch = /^app\.switch-([1-9])$/.exec(id);
  if (switchMatch) {
    activateStudioTabByNumber(Number(switchMatch[1]));
    return true;
  }
  if (id === "tabs.new") {
    useTabs.getState().openTab({ kind: "terminals", title: "Terminal" });
    const active = useTabs.getState().activeTabId;
    if (active) activateStudioTab(active);
    return true;
  }
  if (id === "app.launcher") {
    useTabs.getState().openTab({ kind: "apps", title: "Apps" });
    const active = useTabs.getState().activeTabId;
    if (active) activateStudioTab(active);
    return true;
  }
  if (id === "tabs.close" || id === "app.close") {
    const active = useTabs.getState().activeTabId;
    if (active) closeStudioTab(active);
    return true;
  }
  if (id === "app.show-desktop" || id.startsWith("app.tile-") || id === "app.minimize" || id === "app.toggle-full-size" || id === "app.restore-size") return true;
  return false;
}
