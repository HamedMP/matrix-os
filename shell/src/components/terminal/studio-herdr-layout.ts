import type { PaneNode } from "@/stores/terminal-store";
import type { PaneNode as HerdrNode, PaneTab } from "@matrix-os/ui/terminal-pane-tree";
import { getFirstPaneId, hasPaneId, type Tab } from "./terminal-layout";
import { splitKey } from "./pane-grid-layout";

/** Convert the saved host layout without changing pane ids, the attach ref, or pending state. */
export function studioHerdrTab(tab: Tab, focused: string | null | undefined, zoom: string | null): { view: PaneTab; panes: ReadonlyMap<string, Extract<PaneNode, { type: "pane" }>> } {
  const panes = new Map<string, Extract<PaneNode, { type: "pane" }>>();
  const convert = (node: PaneNode): HerdrNode => {
    if (node.type === "pane") {
      panes.set(node.id, node);
      return { type: "leaf", id: node.id, terminal: node.sessionId ?? "pending" };
    }
    return { type: "split", id: splitKey(node), axis: node.direction === "horizontal" ? "row" : "column", ratio: node.ratio,
      first: convert(node.children[0]), second: convert(node.children[1]) };
  };
  const root = convert(tab.paneTree);
  return { view: { id: tab.id, root, focus: focused && hasPaneId(tab.paneTree, focused) ? focused : getFirstPaneId(tab.paneTree), zoom }, panes };
}

/** Shared layout edits may only rearrange the host's existing panes. */
export function studioPaneTree(node: HerdrNode, panes: ReturnType<typeof studioHerdrTab>["panes"]): PaneNode | null {
  if (node.type === "leaf") return panes.get(node.id) ?? null;
  const first = studioPaneTree(node.first, panes);
  const second = studioPaneTree(node.second, panes);
  if (!first || !second) return null;
  return { type: "split", direction: node.axis === "row" ? "horizontal" : "vertical", ratio: node.ratio, children: [first, second] };
}
