import type { ShortcutActionId } from "@matrix-os/contracts/keyboard-shortcuts";
import { closeFocusedInspectorTab } from "../work/inspector-close";
import { create } from "zustand";
import { toast } from "sonner";
import { useTabs, type Tab } from "../../stores/tabs";
import { closeApp, focusApp } from "../desktop-shell/app-switching";
import { dispatchLibraryCommand, agentRowTerminalTarget, sidebarTerminalKey, tabSurfaceMeta, type SidebarRow } from "@matrix-os/ui/studio";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { openAgentTerminal } from "../agents/open-agent-terminal";
import { localSessionName } from "../terminal-window/use-local-terminals";
import { LOCAL_TERMINAL_SESSION_PREFIX } from "../../../../shared/local-terminals";
import { desktopTabScope } from "./desktop-tab-views";
import { openExistingStudioTerminalTab, openLocalTerminalTab, openSingleTerminalTab } from "../terminal/open-single-terminal-tab";
import { requestTerminalPaneClose, STUDIO_CLOSE_TERMINAL_PANE, type StudioCloseRequest } from "./close-focused-terminal";
import { activeStudioMainTerminal, copyMainTerminalLayout, copyStudioPaneGroup, showStudioMainTerminal, useStudioMainTerminal } from "./studio-main-terminal";

const MAX_HIDDEN = 50;
let pendingRowSelection = 0;
let pendingRuntimeSwitch: AbortController | null = null;

function retireStudioRowIntent() {
  pendingRowSelection += 1;
  const pending = pendingRuntimeSwitch;
  pendingRuntimeSwitch = null;
  pending?.abort();
}

function clearMainTerminal() {
  retireStudioRowIntent();
  if (useStudioMainTerminal.getState().selection) useStudioMainTerminal.setState({ selection: null });
}

function bindStudioRowIntent(open: (sessionName: string) => void): (sessionName: string) => void {
  retireStudioRowIntent();
  const sequence = pendingRowSelection;
  const initialTabId = useTabs.getState().activeTabId;
  return (sessionName) => {
    if (sequence !== pendingRowSelection || !useStudioTabsView.getState().mounted) return;
    const activeTabId = useTabs.getState().activeTabId;
    // A verified runtime switch can clear the old runtime's tabs before the callback.
    if (activeTabId !== null && activeTabId !== initialTabId) return;
    pendingRowSelection += 1;
    open(sessionName);
  };
}

function openRemoteStudioRow(target: { workspaceId: string; tabId: string; runtimeSlot: string }, open: (sessionName: string) => void) {
  const apply = bindStudioRowIntent(open);
  const controller = new AbortController();
  pendingRuntimeSwitch = controller;
  const done = () => { if (pendingRuntimeSwitch === controller) pendingRuntimeSwitch = null; };
  void openAgentTerminal({ kind: "terminal", workspaceId: target.workspaceId, tabId: target.tabId }, target.runtimeSlot, (sessionName) => {
    done();
    apply(sessionName);
  }, controller.signal).then(done, (error: unknown) => {
    done();
    console.warn("[studio] remote terminal could not open:", error instanceof Error ? error.name : "UnknownError");
  });
}

interface StudioTabsView {
  /** Tabs that cannot be closed (Chat, Files) hide from the Studio strip instead; focusing one shows it again. */
  hidden: string[];
  mounted: boolean;
  paneFocusRequest: number;
  requestPaneFocus(): void;
  /** Studio's own ⌘K palette (3b.9) is open; Desktop and Canvas keep the legacy palette. */
  paletteOpen: boolean;
  setMounted(mounted: boolean): void;
  setPaletteOpen(open: boolean): void;
  hide(id: string): void;
  show(id: string): void;
}

export const useStudioTabsView = create<StudioTabsView>()((set) => ({
  hidden: [],
  mounted: false,
  paneFocusRequest: 0,
  requestPaneFocus: () => set((state) => ({ paneFocusRequest: state.paneFocusRequest + 1 })),
  paletteOpen: false,
  setMounted: (mounted) => {
    if (!mounted) clearMainTerminal();
    set({ mounted });
  },
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  hide: (id) => set((state) => (state.hidden.includes(id) ? state : { hidden: [...state.hidden, id].slice(-MAX_HIDDEN) })),
  show: (id) => set((state) => (state.hidden.includes(id) ? { hidden: state.hidden.filter((h) => h !== id) } : state)),
}));


export function visibleStudioTabs(tabs: readonly Tab[], hidden: readonly string[]): Tab[] {
  return tabs.filter((tab) => !hidden.includes(tab.id));
}

/** A tab whose registered surface is a full page (Figma 4.3 Agents): no sidebar or tab strip while it shows. */
export function isStudioPageTab(tab: Pick<Tab, "kind" | "studioRef">): boolean {
  return tab.kind === "studio" && tabSurfaceMeta(tab.studioRef ?? null).page;
}

/** ⌘W in Studio: closes into the shared closed-app history, so ⌘⇧T reopens it in any view. */
export function closeStudioTab(id: string): void {
  const activeTabId = useTabs.getState().activeTabId;
  const main = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeTabId);
  if (main?.tab.id === id) { clearMainTerminal(); return; }
  const tab = useTabs.getState().tabs.find((candidate) => candidate.id === id);
  if (!tab) return;
  if (!main && activeTabId === id) retireStudioRowIntent();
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
  if (main && useStudioMainTerminal.getState().selection === main) {
    useStudioMainTerminal.setState({ selection: { ...main, anchorTabId: useTabs.getState().activeTabId } });
  }
}

interface StudioTarget {
  /** The sidebar's computer selection: "all", "local" (This computer), "ssh:<name>" or a Matrix computer id. */
  selection: "all" | string;
  setSelection(selection: "all" | string): void;
  /** This window's Matrix computer id (`computer:<slot>`), set by the Studio root. */
  currentComputerId: string | null;
  setCurrentComputer(computerId: string | null): void;
}

/** Shared by the sidebar, ⌘T, the tab bar +, the sidebar + and the palette, so they agree on the target. */
export const useStudioTarget = create<StudioTarget>()((set) => ({
  selection: "all",
  setSelection: (selection) => set({ selection }),
  currentComputerId: null,
  setCurrentComputer: (currentComputerId) => set({ currentComputerId }),
}));

export type NewTerminalTarget = { kind: "matrix" } | { kind: "local"; machine?: string } | { kind: "other"; computerId: string };

/**
 * Where a new terminal starts (Hamed P0 item 15): the chosen computer; with All computers, the active tab's
 * computer (a This computer session → This computer); otherwise this window's Matrix computer. Another Matrix computer
 * can't be reached from this window, which the caller says instead of starting on the wrong one.
 */
export function resolveNewTerminalTarget(chosen: string, activeTab: Pick<Tab, "kind" | "sessionName"> | undefined, currentComputerId: string | null = null): NewTerminalTarget {
  if (chosen === "local") return { kind: "local" };
  if (chosen.startsWith("ssh:")) return { kind: "local", machine: chosen.slice("ssh:".length) };
  if (chosen !== "all") return currentComputerId === null || chosen === currentComputerId ? { kind: "matrix" } : { kind: "other", computerId: chosen };
  // With All computers, the active terminal's machine: This computer, or the SSH machine its session runs on.
  if (activeTab?.kind === "terminal" && activeTab.sessionName?.startsWith(localSessionName(""))) {
    const id = activeTab.sessionName.slice(localSessionName("").length);
    const separator = id.indexOf("/");
    return separator > 0 ? { kind: "local", machine: id.slice(0, separator) } : { kind: "local" };
  }
  return { kind: "matrix" };
}

/**
 * Studio's New terminal (D42, Figma 3b.1): one session opened as a single terminal pane on the target computer,
 * so Studio's sidebar stays the session navigator. `computerId` is a computer row's own "+"; otherwise the
 * sidebar selection decides. A Matrix computer falls back to the Terminals tab and its retry when no session can
 * be created; This computer and SSH machines retry on the same machine.
 */
export async function openNewStudioTerminal(computerId?: string, checkoutPath?: string, onCreated?: (address: string) => void): Promise<void> {
  const { tabs, activeTabId } = useTabs.getState();
  const main = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeTabId);
  const { selection, currentComputerId } = useStudioTarget.getState();
  const target = resolveNewTerminalTarget(computerId ?? selection, main?.tab ?? tabs.find((tab) => tab.id === activeTabId), currentComputerId);
  if (checkoutPath !== undefined && (target.kind !== "local" || target.machine || !checkoutPath.startsWith("/"))) {
    toast.error("Open this checkout on its computer first.");
    return;
  }
  if (target.kind === "other") {
    toast.info("Open that computer to start a terminal there.");
    return;
  }
  // A terminal takes seconds to start. If the user switches tabs meanwhile (Ctrl+1, a click), their choice
  // stands: the new terminal opens behind it instead of taking over when it arrives.
  let movedOn = false;
  const background = () => (movedOn = useTabs.getState().activeTabId !== activeTabId
    || activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeTabId) !== main);
  if (target.kind === "local") {
    if (!(await openLocalTerminalTab(target.machine, { background, checkoutPath, onCreated }))) return;
  } else if (!(await openSingleTerminalTab({ background, onCreated }))) {
    return;
  }
  if (movedOn) return;
  const active = useTabs.getState().activeTabId;
  if (active) activateStudioTab(active);
}

export function activateStudioTab(id: string): void {
  clearMainTerminal();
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
  if (id === "tabs.close" && closeFocusedInspectorTab()) return true;
  const current = useTabs.getState().activeTabId;
  const mainTab = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, current)?.tab;
  if (dispatchLibraryCommand(id, mainTab?.id ?? current)) return true;
  if (id === "nav.palette") {
    const view = useStudioTabsView.getState();
    view.setPaletteOpen(!view.paletteOpen);
    return true;
  }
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
    // ⌘N in Studio is a new chat draft from any tab or none (Figma 3b.13 "⌘N chat"); Desktop's handler needs
    // a desktop surface record, which Studio-opened tabs do not have. It opens the same canonical Chat view as
    // the sidebar's New chat, never a separate chat tab (Hamed 2026-12-13).
    useTabs.getState().openTab({ kind: "chat", title: "Chat", chatView: "draft", closable: false });
    const created = useTabs.getState().activeTabId;
    if (created) activateStudioTab(created);
    return true;
  }
  if (id === "tabs.new") {
    void openNewStudioTerminal();
    return true;
  }
  if (id === "terminal.focus") {
    const { tabs, activeTabId } = useTabs.getState();
    if (activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeTabId)) {
      useStudioTabsView.getState().requestPaneFocus();
      return true;
    }
    const isTerminal = (tab: Tab) => tab.kind === "terminal" || tab.kind === "terminals";
    const terminal = tabs.find((tab) => tab.id === activeTabId && isTerminal(tab)) ?? tabs.find(isTerminal);
    if (terminal) {
      activateStudioTab(terminal.id);
      useStudioTabsView.getState().requestPaneFocus();
    } else void openNewStudioTerminal();
    return true;
  }
  if (id === "app.launcher") {
    useTabs.getState().openTab({ kind: "apps", title: "Apps" });
    const active = useTabs.getState().activeTabId;
    if (active) activateStudioTab(active);
    return true;
  }
  if (id === "tabs.close" || id === "terminal.end" || id === "app.close") {
    const active = useTabs.getState().activeTabId;
    const main = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, active);
    const tab = main?.tab ?? useTabs.getState().tabs.find((candidate) => candidate.id === active);
    if (id !== "app.close" && (tab?.kind === "terminals" || (tab?.kind === "terminal" && tab.sessionName && !tab.sharedScopeId))) {
      const intent = id === "terminal.end" ? "end" : "hide";
      // Only a mounted pane can supply the selected binding and exact focus needed by End.
      const request = new CustomEvent<StudioCloseRequest>(STUDIO_CLOSE_TERMINAL_PANE, { detail: { tabId: tab.id, intent }, cancelable: true });
      if (window.dispatchEvent(request) && intent === "hide") {
        if (tab.kind === "terminal") requestTerminalPaneClose(tab, () => closeStudioTab(tab.id), intent);
        else closeStudioTab(tab.id);
      }
      return true;
    }
    if (id !== "terminal.end" && tab) closeStudioTab(tab.id);
    return true;
  }
  if (id === "app.show-desktop" || id.startsWith("app.tile-") || id === "app.minimize" || id === "app.toggle-full-size" || id === "app.restore-size") return true;
  return false;
}

/**
 * Opens a sidebar row as a Studio tab: This computer / SSH terminals through the local engine, the current
 * computer's terminals by address, projects as project tabs. Other computers' sessions open with B4.
 */
/**
 * 5.1 (Figma `3060:17209`, t1jb call): the master chat is the first tab. Adds it at the front, in the background,
 * unless a tab already shows it; the tabs store then restores it in place.
 */
export function ensureMasterChatTabFirst(master: { chatId: string; title: string }): void {
  if (useTabs.getState().tabs.some((tab) => tab.chatId === master.chatId)) return;
  const id = useTabs.getState().openTabInBackground({ kind: "chat", title: master.title, chatId: master.chatId, chatView: "conversation", closable: false });
  useTabs.setState((state) => {
    const tab = state.tabs.find((entry) => entry.id === id);
    return tab ? { tabs: [tab, ...state.tabs.filter((entry) => entry.id !== id)] } : state;
  });
}

/** The session name a terminal row opens on this runtime; null for another Matrix computer's terminal. */
export function studioTerminalSessionName(computerId: string, terminalId: string, currentComputerId: string): string | null {
  if (computerId === "local" || computerId.startsWith("ssh:")) return localSessionName(terminalId);
  return computerId === currentComputerId ? terminalId : null;
}

export function openStudioRow(row: SidebarRow, currentComputerId: string, reusePane = false): void {
  const open = useTabs.getState().openTab;
  if (row.type === "session") {
    if (row.inert) return;
    const openTerminal = (sessionName: string) => openStudioRowTerminal(sessionName, row.session.title, reusePane);
    if (row.computerId === "local" || row.computerId.startsWith("ssh:")) openTerminal(localSessionName(row.session.id));
    else if (row.computerId === currentComputerId) openTerminal(row.session.id);
    else {
      // Another computer's agent only opens after the verified runtime switch.
      const target = agentRowTerminalTarget(row);
      if (target) openRemoteStudioRow(target, openTerminal);
    }
    return;
  } else if (row.type === "project" && row.computerId === currentComputerId && row.project.id !== "__loose__") {
    open({ kind: "project", title: row.project.name, projectSlug: row.project.id });
  } else if (row.type === "chat") {
    openStudioChatTab(row.chat.id, row.chat.title);
    return;
  } else return;
  const id = useTabs.getState().activeTabId;
  if (id) activateStudioTab(id);
}

function focusExistingStudioPane(sessionName: string): boolean {
  const { activeTabId, tabs } = useTabs.getState();
  const panes = useStudioPaneTrees.getState();
  const candidates = [activeTabId, ...panes.order.toReversed()];
  for (const id of candidates) {
    if (!id) continue;
    const saved = panes.trees[id];
    const tab = tabs.find((entry) => entry.id === id && entry.kind === "terminal" && !entry.sharedScopeId);
    if (!saved || !tab || saved.origin !== tab.sessionName) continue;
    const leaf = leaves(saved.tab.root).find((candidate) => candidate.terminal === sessionName);
    if (!leaf) continue;
    if (saved.tab.focus !== leaf.id) panes.save(id, { ...saved, tab: { ...saved.tab, focus: leaf.id, zoom: null } });
    activateStudioTab(id);
    useStudioTabsView.getState().requestPaneFocus();
    return true;
  }
  return false;
}

function openStudioRowTerminal(sessionName: string, title: string, reusePane: boolean): void {
  if (reusePane && focusExistingStudioPane(sessionName)) return;
  const main = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, useTabs.getState().activeTabId);
  openExistingStudioTerminalTab(sessionName, title);
  const tabId = useTabs.getState().activeTabId;
  if (!tabId) return;
  if (main) copyMainTerminalLayout(main, tabId, sessionName);
  copyStudioPaneGroup(tabId, sessionName);
  activateStudioTab(tabId);
  if (reusePane) useStudioTabsView.getState().requestPaneFocus();
}

/** Ordinary terminal navigation changes Studio's main area without adding a workspace tab. */
export function selectStudioRow(row: SidebarRow, currentComputerId: string): void {
  if (row.type !== "session") { openStudioRow(row, currentComputerId); return; }
  if (row.inert) return;
  const select = (sessionName: string) => showStudioMainTerminal(sessionName, row.session.title, row.key);
  if (row.computerId === "local" || row.computerId.startsWith("ssh:")) bindStudioRowIntent(select)(localSessionName(row.session.id));
  else if (row.computerId === currentComputerId) bindStudioRowIntent(select)(row.session.id);
  else {
    const target = agentRowTerminalTarget(row);
    if (target) openRemoteStudioRow(target, select);
  }
}

/** A chat as a conversation tab, like Chat import and Rabbits open one: a chat row, or a master chat's scope (5.1). */
export function openStudioChatTab(chatId: string, title: string): void {
  useTabs.getState().openTab({ kind: "chat", title, chatId, chatView: "conversation", closable: false });
  const id = useTabs.getState().activeTabId;
  if (id) activateStudioTab(id);
}

/** The sidebar row for the active tab, so the sidebar marks what is on screen (terminal or project). */
export function sidebarKeyForTab(tab: Tab | undefined, computerId: string, focusedSessionName?: string): string | null {
  if (!tab) return null;
  if (tab.kind === "terminal" && tab.sessionName) {
    const sessionName = focusedSessionName ?? tab.sessionName;
    if (!sessionName.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) return sidebarTerminalKey(computerId, sessionName);
    const { computerId: nativeComputerId } = desktopTabScope({ ...tab, sessionName }, computerId);
    return sidebarTerminalKey(nativeComputerId, sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length));
  }
  if (tab.kind === "project" && tab.projectSlug) return `p:${computerId}:${tab.projectSlug}`;
  return null;
}

/** Tabs drawn by a native view above the renderer (same rule as Desktop's surface frame). */
export function isNativeEmbedTab(tab: Pick<Tab, "kind">): boolean {
  return tab.kind === "home" || tab.kind === "app" || tab.kind === "browser" || tab.kind === "vscode";
}
