"use client";

import { useEffect } from "react";
import type { SidebarSplitSource } from "@matrix-os/ui/studio/model";
import type { PaneNode } from "@/stores/terminal-store";
import { useWebPaneSnapshots } from "@/stores/studio/web-pane-snapshots";
import type { Tab } from "./terminal-layout";
import { isCanonicalShellSessionId } from "./terminal-session-id";

/** Herdr caps a tab at 16 panes; deeper trees are malformed. */
const MAX_PANES = 16;

function paneLeaves(node: PaneNode, out: Array<{ paneId: string; terminalId: string }> = [], depth = 0): Array<{ paneId: string; terminalId: string }> {
  if (out.length >= MAX_PANES || depth > 32) return out;
  if (node.type === "pane") {
    if (node.sessionId && isCanonicalShellSessionId(node.sessionId)) out.push({ paneId: node.id, terminalId: node.sessionId });
    return out;
  }
  paneLeaves(node.children[0], out, depth + 1);
  paneLeaves(node.children[1], out, depth + 1);
  return out;
}

/** The window's tabs with two or more canonical terminal panes, each as a split of its first pane's terminal. */
export function webPaneSplits(instance: string, tabs: readonly Tab[]): SidebarSplitSource[] {
  const splits: SidebarSplitSource[] = [];
  for (const tab of tabs) {
    const panes = paneLeaves(tab.paneTree);
    if (panes.length < 2) continue;
    splits.push({ id: `${instance}:${tab.id}`, originTerminalId: panes[0]!.terminalId, panes });
  }
  return splits;
}

/** Publishes this Terminal window's split tabs for the Studio sidebar (read-only), and clears them on unmount. */
export function usePublishPaneSnapshot(instance: string, tabs: readonly Tab[]): void {
  useEffect(() => {
    useWebPaneSnapshots.getState().publish(instance, webPaneSplits(instance, tabs));
  }, [instance, tabs]);
  useEffect(() => () => useWebPaneSnapshots.getState().clear(instance), [instance]);
}
