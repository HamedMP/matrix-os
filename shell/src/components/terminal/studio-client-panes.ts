"use client";

import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { toast } from "sonner";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { ComputerBindingContext } from "@matrix-os/ui/computers";
import type { PaneTab } from "@matrix-os/ui/terminal-pane-tree";
import { registerStudioCommand, studioKeyboardDefinition, STUDIO_SPLIT_FOCUSED_PANE } from "@matrix-os/ui/studio";
import { WEB_TERMINAL_ENDED } from "../studio/use-web-terminal-close";
import { useWebEndTerminalRequest } from "../studio/web-end-terminal";
import { useWindowManager } from "@/hooks/useWindowManager";
import { getGatewayUrl } from "@/lib/gateway";
import { useWebTerminalBinding, type HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { getAllPaneIds, type PaneNode } from "@/stores/terminal-store";
import { isHerdrRefKey } from "./herdr-shell-session";
import { paneRects } from "./pane-grid-layout";
import { StudioPaneChromeContext, type StudioPaneRenameRequest } from "./studio-pane-chrome";
import { closePaneInTree, genId, getFirstPaneId, hasPaneId, splitPaneWithPane, terminalSessionName, type Tab } from "./terminal-layout";
import { parseTerminalRefKey, terminalRefKey } from "./terminal-session-id";
import { studioHerdrTab, studioPaneTree } from "./studio-herdr-layout";

/** Spec 2706 "Panes": a tab holds at most 16 leaves; split is refused beyond that. */
export const MAX_STUDIO_PANES = 16;

type Leaf = Extract<PaneNode, { type: "pane" }>;
type Direction = "left" | "right" | "up" | "down";

function findLeaf(node: PaneNode, paneId: string): Leaf | null {
  if (node.type === "pane") return node.id === paneId ? node : null;
  return findLeaf(node.children[0], paneId) ?? findLeaf(node.children[1], paneId);
}

/** The nearest pane on `direction`'s side of `paneId` that shares part of its edge, or null. */
export function paneInDirection(tree: PaneNode, paneId: string, direction: Direction): string | null {
  const rects = paneRects(tree);
  const from = rects.get(paneId);
  if (!from) return null;
  const eps = 1e-6;
  let best: { id: string; distance: number } | null = null;
  for (const [id, r] of rects) {
    if (id === paneId) continue;
    const horizontal = direction === "left" || direction === "right";
    const overlaps = horizontal ? r.y < from.y + from.h - eps && r.y + r.h > from.y + eps : r.x < from.x + from.w - eps && r.x + r.w > from.x + eps;
    const distance = direction === "right" ? r.x - (from.x + from.w) : direction === "left" ? from.x - (r.x + r.w)
      : direction === "down" ? r.y - (from.y + from.h) : from.y - (r.y + r.h);
    if (overlaps && distance > -eps && (!best || distance < best.distance)) best = { id, distance };
  }
  return best?.id ?? null;
}

interface VerifiedPaneSplit {
  binding: HostedWebTerminalBinding;
  isCurrent(): boolean;
}

/**
 * Starts a terminal for a new pane: in the split pane's workspace, or the computer's main one for a Herdr pane.
 * It is named after the split pane's folder, numbered past `takenNames` (the terminals already known here).
 */
async function startPaneTerminal(beside: Leaf, takenNames: readonly string[], target?: VerifiedPaneSplit): Promise<string | null> {
  const ref = beside.sessionId && !isHerdrRefKey(beside.sessionId) ? parseTerminalRefKey(beside.sessionId) : null;
  const post = (path: string, body: unknown) => target
    ? target.binding.requestWhen(path, { method: "POST", body, timeoutMs: 10_000 }, target.isCurrent)
    : fetch(`${getGatewayUrl()}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
  try {
    let workspaceId = ref?.workspaceId;
    const taken = [...takenNames];
    if (!workspaceId) {
      const ensured = await post("/api/terminal/workspaces/ensure", {});
      const payload = ensured?.ok ? await ensured.json() as { workspace?: { id?: unknown; tabs?: unknown } } : null;
      if (typeof payload?.workspace?.id !== "string") return null;
      workspaceId = payload.workspace.id;
      if (Array.isArray(payload.workspace.tabs)) {
        for (const tab of payload.workspace.tabs as Array<{ name?: unknown }>) if (typeof tab?.name === "string") taken.push(tab.name);
      }
    }
    const cwd = beside.cwd === "~" ? "" : beside.cwd;
    const res = await post(`/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs`, { name: terminalSessionName("", cwd, taken), cwd });
    if (!res?.ok) return null;
    const data = await res.json() as { tab?: { id?: unknown } };
    return typeof data.tab?.id === "string" ? terminalRefKey({ workspaceId, tabId: data.tab.id }) : null;
  } catch (err: unknown) {
    if (target && !target.isCurrent()) return null;
    console.warn("[terminal] split pane terminal failed:", err instanceof Error ? err.name : "UnknownError");
    return null;
  }
}

interface StudioClientPanesOptions {
  tabsRef: RefObject<Tab[]>;
  setTabs: Dispatch<SetStateAction<Tab[]>>;
  requestPaneFocus: (paneId: string | null) => void;
  markDirty: () => void;
  /** This Terminal tab's launch target: "Open to the side" requests name it. */
  launchTargetId?: string;
  activeTabId?: string;
  setActiveTabId: (id: string) => void;
  focusedPaneId?: string | null;
}

/** A split started a terminal: lists of this computer's terminals refresh now, so the new pane gets its name. */
export const STUDIO_TERMINAL_CREATED_EVENT = "matrix:studio-terminal-created";

export function announceStudioTerminalCreated(): void {
  window.dispatchEvent(new Event(STUDIO_TERMINAL_CREATED_EVENT));
}

/** L10.2 "Open to the side": show a terminal beside the focused pane of the Studio Terminal tab `targetId`. */
export const STUDIO_OPEN_BESIDE_EVENT = "matrix:studio-terminal-open-beside";

const STUDIO_CLOSE_FOCUSED_PANE = "matrix:studio-close-focused-pane";
const STUDIO_END_FOCUSED_PANE = "matrix:studio-end-focused-pane";

export function closeStudioFocusedPane(windowId: string, end = false): void {
  window.dispatchEvent(new CustomEvent(end ? STUDIO_END_FOCUSED_PANE : STUDIO_CLOSE_FOCUSED_PANE, { detail: windowId }));
}

export function dispatchStudioOpenBeside(terminalRef: string, targetId: string): void {
  window.dispatchEvent(new CustomEvent(STUDIO_OPEN_BESIDE_EVENT, { detail: { terminalRef, targetId } }));
}

function leafWithSession(node: PaneNode, sessionId: string): Leaf | null {
  if (node.type === "pane") return node.sessionId === sessionId ? node : null;
  return leafWithSession(node.children[0], sessionId) ?? leafWithSession(node.children[1], sessionId);
}

/**
 * Studio's Terminal tab: split, close, zoom and focus on this Terminal's own pane tree (spec 2706 "Panes", the Web
 * twin of Electron's StudioTerminalPanes). `run` is null outside Studio, where panes keep the computer's controls.
 * Closing a pane keeps its terminal running, and the last pane of a tab stays.
 */
export function useStudioClientPanes(options: StudioClientPanesOptions) {
  const chrome = useContext(StudioPaneChromeContext);
  const inStudio = chrome !== null;
  const [zoomed, setZoomed] = useState<string | null>(null);
  const [renameRequest, setRenameRequest] = useState<StudioPaneRenameRequest | null>(null);
  const splitting = useRef(false);
  const latest = useRef(options);
  const latestChrome = useRef(chrome);
  useLayoutEffect(() => { latest.current = options; latestChrome.current = chrome; });

  const closeTabView = useCallback((tabId: string) => {
    const current = latest.current;
    const tabs = current.tabsRef.current;
    if (!tabs.some((tab) => tab.id === tabId)) return;
    const remaining = tabs.filter((tab) => tab.id !== tabId);
    if (remaining.length === 0 && current.launchTargetId) {
      const windows = useWindowManager.getState();
      if (windows.windows.find((win) => win.id === current.launchTargetId)?.terminalPersistence === "ephemeral") {
        // A focus change can render before unmount. Keep the tree and its cleanup ref in sync.
        current.tabsRef.current = [];
        current.setTabs([]);
      }
      windows.closeWindow(current.launchTargetId);
      return;
    }
    current.markDirty();
    current.tabsRef.current = remaining;
    current.setTabs(remaining);
    if (current.activeTabId === tabId) {
      current.setActiveTabId(remaining[0]?.id ?? "");
      current.requestPaneFocus(remaining[0] ? getFirstPaneId(remaining[0].paneTree) : null);
      setZoomed(null);
    }
  }, []);

  const editLayout = (tabId: string, edit: (tab: PaneTab) => PaneTab) => {
    const current = latest.current;
    const tab = current.tabsRef.current.find((entry) => entry.id === tabId);
    if (!tab || current.activeTabId !== tabId) return;
    const { view, panes } = studioHerdrTab(tab, current.focusedPaneId, zoomed);
    const next = edit(view);
    if (next === view) return;
    const paneTree = studioPaneTree(next.root, panes);
    if (!paneTree) return;
    current.markDirty();
    const tabs = current.tabsRef.current.map((entry) => entry.id === tabId ? { ...entry, paneTree } : entry);
    current.tabsRef.current = tabs;
    current.setTabs(tabs);
    if (next.focus !== view.focus) current.requestPaneFocus(next.focus);
    setZoomed(next.zoom);
  };

  const run = useCallback((paneId: string, action: TerminalPaneAction, target?: VerifiedPaneSplit) => {
    const { tabsRef, setTabs, requestPaneFocus, markDirty } = latest.current;
    const tabOf = () => tabsRef.current.find((tab) => hasPaneId(tab.paneTree, paneId));
    const commit = (tabId: string, paneTree: PaneNode) => {
      markDirty();
      const next = tabsRef.current.map((tab) => (tab.id === tabId ? { ...tab, paneTree } : tab));
      tabsRef.current = next;
      setTabs(next);
    };
    const tab = tabOf();
    const leaf = tab ? findLeaf(tab.paneTree, paneId) : null;
    if (!tab || !leaf) return;
    switch (action.type) {
      case "split": {
        if (splitting.current || (target && !target.isCurrent())) return;
        if (getAllPaneIds(tab.paneTree).length >= MAX_STUDIO_PANES) {
          toast.error(`This tab has ${MAX_STUDIO_PANES} panes, the most it can hold. Close one to split again.`);
          return;
        }
        splitting.current = true;
        const takenNames = [
          ...(latestChrome.current?.terminalNames?.() ?? []),
          ...tabsRef.current.map((entry) => entry.label),
        ];
        void startPaneTerminal(leaf, takenNames, target).then((sessionId) => {
          splitting.current = false;
          if (target && !target.isCurrent()) return;
          if (!sessionId) { toast.error("Couldn't start a terminal for the new pane. Try again."); return; }
          announceStudioTerminalCreated();
          // Other pane changes may have landed while the terminal started: split the tree as it is now.
          const now = tabOf();
          if (!now) return;
          const pane: Leaf = { type: "pane", id: genId(), cwd: leaf.cwd, sessionId };
          commit(now.id, splitPaneWithPane(now.paneTree, paneId, action.direction === "right" ? "horizontal" : "vertical", pane));
          setZoomed(null);
          requestPaneFocus(pane.id);
        });
        return;
      }
      case "close": {
        const next = closePaneInTree(tab.paneTree, paneId);
        if (!next) { closeTabView(tab.id); return; }
        commit(tab.id, next);
        if (tab.id === latest.current.activeTabId) {
          setZoomed(null);
          requestPaneFocus(getFirstPaneId(next));
        }
        return;
      }
      case "fullscreen":
        if (tab.paneTree.type === "split") setZoomed((current) => (current === paneId ? null : paneId));
        return;
      case "focus": {
        const target = paneInDirection(tab.paneTree, paneId, action.direction);
        if (target) { setZoomed(null); requestPaneFocus(target); }
        return;
      }
      default:
        return;
    }
  }, [closeTabView]);

  const requestClose = useEffectEvent((event: Event) => {
    const { launchTargetId, activeTabId, focusedPaneId, tabsRef } = latest.current;
    if (!chrome || !launchTargetId || (event as CustomEvent<unknown>).detail !== launchTargetId) return;
    const tab = tabsRef.current.find((entry) => entry.id === activeTabId);
    if (!tab) return;
    const pane = tab.paneTree.type === "pane" ? tab.paneTree : focusedPaneId && findLeaf(tab.paneTree, focusedPaneId);
    if (!pane) return;
    if (event.type === STUDIO_END_FOCUSED_PANE) {
      if (pane.sessionId) chrome.requestCloseTerminal?.({
        terminalRef: pane.sessionId, title: chrome.titleOf(pane.sessionId, pane.cwd) ?? pane.sessionId,
        paneId: pane.id, windowId: launchTargetId,
      });
    } else {
      run(pane.id, { type: "close" });
    }
  });
  const terminalEnded = useEffectEvent((event: Event) => {
    const { terminalRef, generation } = (event as CustomEvent<{ terminalRef: string; generation: number }>).detail;
    if (!chrome || chrome.terminalBindingGeneration !== generation) return;
    for (const tab of latest.current.tabsRef.current) {
      for (const id of getAllPaneIds(tab.paneTree)) {
        if (findLeaf(tab.paneTree, id)?.sessionId === terminalRef) run(id, { type: "close" });
      }
    }
  });
  const windowId = options.launchTargetId;
  useEffect(() => {
    if (!inStudio || !windowId) return;
    const listener = (event: Event) => requestClose(event);
    const splitFocused = (event: Event) => {
      if ((event as CustomEvent<unknown>).detail !== windowId) return;
      const { activeTabId, focusedPaneId, tabsRef } = latest.current;
      const tab = tabsRef.current.find(({ id }) => id === activeTabId);
      if (!tab) return;
      const pane = tab.paneTree.type === "pane" ? tab.paneTree : focusedPaneId && findLeaf(tab.paneTree, focusedPaneId);
      if (pane) run(pane.id, { type: "split", direction: "right" });
    };
    const ended = (event: Event) => terminalEnded(event);
    window.addEventListener(STUDIO_CLOSE_FOCUSED_PANE, listener);
    window.addEventListener(STUDIO_END_FOCUSED_PANE, listener);
    window.addEventListener(WEB_TERMINAL_ENDED, ended);
    window.addEventListener(STUDIO_SPLIT_FOCUSED_PANE, splitFocused);
    return () => {
      window.removeEventListener(STUDIO_CLOSE_FOCUSED_PANE, listener);
      window.removeEventListener(STUDIO_END_FOCUSED_PANE, listener);
      window.removeEventListener(WEB_TERMINAL_ENDED, ended);
      window.removeEventListener(STUDIO_SPLIT_FOCUSED_PANE, splitFocused);
      const store = useWebEndTerminalRequest.getState();
      if (store.pending?.windowId === windowId) store.clear();
    };
  }, [inStudio, windowId, run]);

  const bindingSource = useContext(ComputerBindingContext);
  const binding = useWebTerminalBinding();
  const surfaceFocused = useWindowManager((state) => Boolean(windowId && state.focusedWindowId === windowId));
  const commandsEnabled = chrome?.commandsEnabled !== false;
  useLayoutEffect(() => {
    // Settings covers the pane without changing window focus or its computer binding.
    if (!inStudio || !windowId || !surfaceFocused || !commandsEnabled || !binding) return;
    const split = studioKeyboardDefinition("terminal.split-right");
    const focus = studioKeyboardDefinition("terminal.focus");
    const rename = studioKeyboardDefinition("terminal.rename");
    if (!split || !focus || !rename) return;
    let registered = true;

    function viewCurrent(): boolean {
      const chrome = latestChrome.current;
      const { windows, focusedWindowId } = useWindowManager.getState();
      const target = bindingSource?.current();
      if (!registered || target?.status !== "bound" || target.binding !== binding || binding.signal.aborted
        || binding.documentGatewayUrl !== getGatewayUrl() || latest.current.launchTargetId !== windowId
        || focusedWindowId !== windowId || !chrome || chrome.windowId !== windowId
        || chrome.computer.connection !== "connected" || chrome.terminalBindingGeneration !== binding.generation) return false;
      const surface = windows.find((entry) => entry.id === windowId);
      return !!surface && !surface.minimized && !surface.sharedTerminalScopeId;
    }

    function activeTab(): Tab | undefined {
      const { tabsRef, activeTabId } = latest.current;
      return tabsRef.current.find(({ id }) => id === activeTabId);
    }

    function commandPane(): Leaf | null {
      if (!viewCurrent()) return null;
      const tab = activeTab();
      if (!tab) return null;
      const { focusedPaneId } = latest.current;
      const pane = tab.paneTree.type === "pane" ? tab.paneTree
        : focusedPaneId ? findLeaf(tab.paneTree, focusedPaneId) : null;
      const ref = pane?.sessionId;
      if (!ref || (!parseTerminalRefKey(ref) && !isHerdrRefKey(ref))) return null;
      const presence = latestChrome.current?.presenceOf?.(ref);
      return presence && presence.status !== "offline" && presence.status !== "failed" ? pane : null;
    }

    const canRun = () => commandPane() !== null;
    const unregisterSplit = registerStudioCommand({
      id: split.id, title: split.title, group: split.group, canRun,
      run() {
        const pane = commandPane();
        if (!pane) return;
        const tabId = activeTab()?.id;
        run(pane.id, { type: "split", direction: "right" }, {
          binding,
          isCurrent() {
            if (!viewCurrent()) return false;
            const tab = activeTab();
            return !!tab && tab.id === tabId && findLeaf(tab.paneTree, pane.id)?.sessionId === pane.sessionId;
          },
        });
      },
    });
    const unregisterFocus = registerStudioCommand({
      id: focus.id, title: focus.title, group: focus.group, canRun,
      run(direction) {
        const pane = commandPane();
        if (pane && typeof direction === "string") run(pane.id, { type: "focus", direction });
      },
    });
    function prepareRename() {
      const pane = commandPane();
      const tabId = activeTab()?.id;
      if (!pane?.sessionId || !tabId) return null;
      const commit = latestChrome.current?.prepareRename?.(pane.sessionId, () => {
        const current = commandPane();
        return activeTab()?.id === tabId && current?.id === pane.id && current.sessionId === pane.sessionId;
      });
      return commit ? { paneId: pane.id, commit } : null;
    }
    const unregisterRename = registerStudioCommand({
      id: rename.id, title: rename.title, group: rename.group, canRun: () => prepareRename() !== null,
      run() {
        const request = prepareRename();
        if (request) setRenameRequest(request);
      },
    });
    return () => { registered = false; unregisterRename(); unregisterFocus(); unregisterSplit(); };
  }, [inStudio, windowId, surfaceFocused, commandsEnabled, run, binding, bindingSource]);

  // L10.2 "Open to the side": the terminal joins the active tab beside the focused pane (or is focused if it is there).
  useEffect(() => {
    if (!inStudio) return;
    const onOpenBeside = (event: Event) => {
      const detail = (event as CustomEvent<{ terminalRef?: unknown; targetId?: unknown }>).detail;
      const { tabsRef, setTabs, requestPaneFocus, markDirty, launchTargetId, activeTabId, focusedPaneId } = latest.current;
      if (!detail || typeof detail.terminalRef !== "string" || !launchTargetId || detail.targetId !== launchTargetId) return;
      const tab = tabsRef.current.find((candidate) => candidate.id === activeTabId) ?? tabsRef.current[0];
      if (!tab) return;
      setZoomed(null);
      const already = leafWithSession(tab.paneTree, detail.terminalRef);
      if (already) { requestPaneFocus(already.id); return; }
      if (getAllPaneIds(tab.paneTree).length >= MAX_STUDIO_PANES) {
        toast.error(`This tab has ${MAX_STUDIO_PANES} panes, the most it can hold. Close one to open another beside it.`);
        return;
      }
      const anchorId = focusedPaneId && hasPaneId(tab.paneTree, focusedPaneId) ? focusedPaneId : getFirstPaneId(tab.paneTree);
      const anchor = anchorId ? findLeaf(tab.paneTree, anchorId) : null;
      if (!anchor) return;
      const pane: Leaf = { type: "pane", id: genId(), cwd: anchor.cwd, sessionId: detail.terminalRef };
      markDirty();
      const next = tabsRef.current.map((candidate) => (candidate.id === tab.id ? { ...candidate, paneTree: splitPaneWithPane(candidate.paneTree, anchor.id, "horizontal", pane) } : candidate));
      tabsRef.current = next;
      setTabs(next);
      requestPaneFocus(pane.id);
    };
    window.addEventListener(STUDIO_OPEN_BESIDE_EVENT, onOpenBeside);
    return () => window.removeEventListener(STUDIO_OPEN_BESIDE_EVENT, onOpenBeside);
  }, [inStudio]);

  /** The pane PaneGrid shows over the others while one is zoomed; the others stay mounted behind it. */
  const zoomedIn = (tree: PaneNode): string | null => (zoomed && findLeaf(tree, zoomed) ? zoomed : null);
  return { run: inStudio ? run : null, zoomedIn, editLayout, closeTabView, renameRequest };
}
