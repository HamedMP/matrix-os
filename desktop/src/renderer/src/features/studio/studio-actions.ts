import type { ShortcutActionId } from "@matrix-os/contracts/keyboard-shortcuts";
import { create } from "zustand";
import { useTabs, type Tab } from "../../stores/tabs";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { closeApp, focusApp } from "../desktop-shell/app-switching";
import type { SidebarRow } from "@matrix-os/ui/studio";
import { localSessionName } from "../terminal-window/use-local-terminals";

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
    // The last visible tab closed: nothing is selected, so Studio shows Nothing open.
    else if (active) useTabs.getState().clearActiveTab(active);
  }
}

function openTerminalsFallback(): void {
  useTabs.getState().openTab({ kind: "terminals", title: "Terminal" });
  const active = useTabs.getState().activeTabId;
  if (active) activateStudioTab(active);
}

/**
 * Studio's New terminal (D42, Figma 3b.1): creates one session on the current computer and opens it as a
 * single terminal pane, so Studio's sidebar stays the session navigator. Without a connection, or when the
 * create fails, it opens the Terminals tab, which shows the failure and its retry.
 */
export async function openNewStudioTerminal(): Promise<void> {
  const api = useConnection.getState().api;
  if (!api) return openTerminalsFallback();
  let created: Awaited<ReturnType<ReturnType<typeof useShellSessions.getState>["create"]>> = null;
  try {
    created = await useShellSessions.getState().create(api);
  } catch (error) {
    console.warn("[studio] new terminal failed:", error instanceof Error ? error.name : typeof error);
  }
  if (!created) return openTerminalsFallback();
  useTabs.getState().openTab({ kind: "terminal", title: created.name, sessionName: created.name });
  const active = useTabs.getState().activeTabId;
  if (active) activateStudioTab(active);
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
  if (id === "app.next" || id === "app.previous") {
    const tabs = visibleStudioTabs(useTabs.getState().tabs, useStudioTabsView.getState().hidden);
    if (tabs.length === 0) return true;
    const index = tabs.findIndex((t) => t.id === useTabs.getState().activeTabId);
    const next = tabs[(index + (id === "app.next" ? 1 : tabs.length - 1) + tabs.length) % tabs.length];
    if (next) activateStudioTab(next.id);
    return true;
  }
  if (id === "tabs.new-context") {
    // Desktop's handler needs a desktop surface record, which Studio-opened tabs do not have.
    const active = useTabs.getState().tabs.find((t) => t.id === useTabs.getState().activeTabId);
    if (active && (active.kind === "chat" || (active.kind === "work" && active.workRoute === "chat"))) {
      const created = useTabs.getState().openTabInstance({ kind: "chat", title: "Chat", chatView: "draft", closable: true });
      activateStudioTab(created);
    }
    return true;
  }
  if (id === "tabs.new") {
    void openNewStudioTerminal();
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

/**
 * Opens a sidebar row as a Studio tab: This Mac / SSH terminals through the local engine, the current
 * computer's terminals by address, projects as project tabs. Other computers' sessions open with B4.
 */
export function openStudioRow(row: SidebarRow, currentComputerId: string): void {
  const open = useTabs.getState().openTab;
  if (row.type === "session" && (row.computerId === "local" || row.computerId.startsWith("ssh:"))) {
    open({ kind: "terminal", title: row.session.title, sessionName: localSessionName(row.session.id) });
  } else if (row.type === "session" && row.computerId === currentComputerId) {
    open({ kind: "terminal", title: row.session.title, sessionName: row.session.id });
  } else if (row.type === "project" && row.computerId === currentComputerId && row.project.id !== "__loose__") {
    open({ kind: "project", title: row.project.name, projectSlug: row.project.id });
  } else return;
  const id = useTabs.getState().activeTabId;
  if (id) activateStudioTab(id);
}

/** The sidebar row for the active tab, so the sidebar marks what is on screen (terminal or project). */
export function sidebarKeyForTab(tab: Tab | undefined, computerId: string): string | null {
  if (!tab) return null;
  if (tab.kind === "terminal" && tab.sessionName) return `s:${computerId}:${tab.sessionName}`;
  if (tab.kind === "project" && tab.projectSlug) return `p:${computerId}:${tab.projectSlug}`;
  return null;
}

/** Tabs drawn by a native view above the renderer (same rule as Desktop's surface frame). */
export function isNativeEmbedTab(tab: Pick<Tab, "kind">): boolean {
  return tab.kind === "home" || tab.kind === "app" || tab.kind === "browser" || tab.kind === "vscode";
}
