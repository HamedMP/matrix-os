"use client";

import { useCallback, useContext, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { toast } from "sonner";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { getGatewayUrl } from "@/lib/gateway";
import { getAllPaneIds, type PaneNode } from "@/stores/terminal-store";
import { isHerdrRefKey } from "./herdr-shell-session";
import { StudioPaneChromeContext } from "./studio-pane-chrome";
import { closePaneInTree, genId, getFirstPaneId, hasPaneId, splitPaneWithPane, terminalSessionName, type Tab } from "./terminal-layout";
import { parseTerminalRefKey, terminalRefKey } from "./terminal-session-id";

/** Spec 2706 "Panes": a tab holds at most 16 leaves; split is refused beyond that. */
export const MAX_STUDIO_PANES = 16;

type Leaf = Extract<PaneNode, { type: "pane" }>;
type Rect = { x: number; y: number; w: number; h: number };
type Direction = "left" | "right" | "up" | "down";

function findLeaf(node: PaneNode, paneId: string): Leaf | null {
  if (node.type === "pane") return node.id === paneId ? node : null;
  return findLeaf(node.children[0], paneId) ?? findLeaf(node.children[1], paneId);
}

function paneRects(node: PaneNode, rect: Rect = { x: 0, y: 0, w: 1, h: 1 }, out = new Map<string, Rect>()): Map<string, Rect> {
  if (node.type === "pane") return out.set(node.id, rect);
  const row = node.direction === "horizontal";
  const first = row ? { ...rect, w: rect.w * node.ratio } : { ...rect, h: rect.h * node.ratio };
  const second = row ? { ...rect, x: rect.x + first.w, w: rect.w - first.w } : { ...rect, y: rect.y + first.h, h: rect.h - first.h };
  paneRects(node.children[0], first, out);
  return paneRects(node.children[1], second, out);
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

/** Starts a terminal for a new pane: in the split pane's workspace, or the computer's main one for a Herdr pane. */
async function startPaneTerminal(beside: Leaf): Promise<string | null> {
  const ref = beside.sessionId && !isHerdrRefKey(beside.sessionId) ? parseTerminalRefKey(beside.sessionId) : null;
  const post = (path: string, body: unknown) => fetch(`${getGatewayUrl()}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  try {
    let workspaceId = ref?.workspaceId;
    if (!workspaceId) {
      const ensured = await post("/api/terminal/workspaces/ensure", {});
      const payload = ensured.ok ? await ensured.json() as { workspace?: { id?: unknown } } : null;
      if (typeof payload?.workspace?.id !== "string") return null;
      workspaceId = payload.workspace.id;
    }
    const cwd = beside.cwd === "~" ? "" : beside.cwd;
    const res = await post(`/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs`, { name: terminalSessionName(), cwd });
    if (!res.ok) return null;
    const data = await res.json() as { tab?: { id?: unknown } };
    return typeof data.tab?.id === "string" ? terminalRefKey({ workspaceId, tabId: data.tab.id }) : null;
  } catch (err: unknown) {
    console.warn("[terminal] split pane terminal failed:", err instanceof Error ? err.name : "UnknownError");
    return null;
  }
}

interface StudioClientPanesOptions {
  tabsRef: RefObject<Tab[]>;
  setTabs: Dispatch<SetStateAction<Tab[]>>;
  requestPaneFocus: (paneId: string | null) => void;
  markDirty: () => void;
}

/**
 * Studio's Terminal tab: split, close, zoom and focus on this Terminal's own pane tree (spec 2706 "Panes", the Web
 * twin of Electron's StudioTerminalPanes). `run` is null outside Studio, where panes keep the computer's controls.
 * Closing a pane keeps its terminal running, and the last pane of a tab stays.
 */
export function useStudioClientPanes(options: StudioClientPanesOptions) {
  const inStudio = useContext(StudioPaneChromeContext) !== null;
  const [zoomed, setZoomed] = useState<string | null>(null);
  const splitting = useRef(false);
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });

  const run = useCallback((paneId: string, action: TerminalPaneAction) => {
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
        if (splitting.current) return;
        if (getAllPaneIds(tab.paneTree).length >= MAX_STUDIO_PANES) {
          toast.error(`This tab has ${MAX_STUDIO_PANES} panes, the most it can hold. Close one to split again.`);
          return;
        }
        splitting.current = true;
        void startPaneTerminal(leaf).then((sessionId) => {
          splitting.current = false;
          if (!sessionId) { toast.error("Couldn't start a terminal for the new pane. Try again."); return; }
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
        if (!next) return;
        commit(tab.id, next);
        setZoomed(null);
        requestPaneFocus(getFirstPaneId(next));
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
  }, []);

  /** The tree PaneGrid shows: only the zoomed pane while one is zoomed. */
  const view = (tree: PaneNode): PaneNode => (zoomed ? findLeaf(tree, zoomed) ?? tree : tree);
  return { run: inStudio ? run : null, view };
}
