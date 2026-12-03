// Herdr's layouts as the Terminal window draws them (spec 2720): its binary
// pane trees and its sidebar rows. Every Map and Set here lives for one call
// and is bounded by the limits in shared/herdr-layouts.ts.
import type { PaneNode, PaneTab } from "@matrix-os/ui/terminal-pane-tree";
import type { TerminalSidebarRow } from "@matrix-os/ui/terminal-status-sidebar";
import type { HerdrLayout, HerdrNode, HerdrSpace, HerdrTab } from "../../../../shared/herdr-layouts";
import { localRowKey, sshMachineId } from "./use-terminal-status";

/**
 * Children fold right: `[A, B, C]` is `A | (B | C)`. A split's id is `<container id>:<index of the child before the gap>`.
 * Its ratio is that child's share of itself and all later ones, so it is not clamped: a limit there would change stored sizes.
 */
function paneNode(node: HerdrNode): PaneNode {
  if (node.type === "pane") return { type: "leaf", id: node.id, terminal: localRowKey(node.terminal) };
  const last = node.children.length - 1;
  let folded = paneNode(node.children[last]!);
  let weight = node.children[last]!.weight;
  for (let gap = last - 1; gap >= 0; gap -= 1) {
    const child = node.children[gap]!;
    weight += child.weight;
    folded = {
      type: "split", id: `${node.id}:${gap}`, axis: node.type,
      ratio: child.weight / weight,
      first: paneNode(child), second: folded,
    };
  }
  return folded;
}

/** A Herdr tab as a pane tab, its first pane focused. Null when it is read-only. */
export function herdrPaneTab(tab: HerdrTab): PaneTab | null {
  if (tab.readOnly || !tab.root) return null;
  const root = paneNode(tab.root);
  let first = root;
  while (first.type === "split") first = first.first;
  return { id: tab.id, root, focus: first.id, zoom: null };
}

/** One machine's space labels by space id: its name, or `Space <position>`, with ` (2)`, ` (3)`… where that is taken. */
export function herdrSpaceLabels(spaces: readonly HerdrSpace[]): Map<string, string> {
  const ownNames = new Set(spaces.map((space) => space.name.trim()));
  const used = new Set<string>();
  const labels = new Map<string, string>();
  spaces.forEach((space, index) => {
    const name = space.name.trim();
    const base = name || `Space ${index + 1}`;
    let label = base;
    // Only the first space of a name keeps it; a generated label also avoids every space's own name.
    for (let count = 2; used.has(label) || (label !== name && ownNames.has(label)); count += 1) label = `${base} (${count})`;
    used.add(label);
    labels.set(space.id, label);
  });
  return labels;
}

/** Layouts whose spaces can be shown: current ones, and the last known ones of a machine out of reach. */
function shownLayouts(layouts: readonly HerdrLayout[]): HerdrLayout[] {
  return layouts.filter((layout) => layout.state === "ready" || layout.state === "offline");
}

/**
 * The machine's panes are Herdr's, not this window's. One out of reach counts only with spaces to show:
 * without any it was never read, or had no layout this window can draw.
 */
export function hasHerdrLayout(layout: HerdrLayout): boolean {
  return layout.state === "ready" || (layout.state === "offline" && layout.spaces.length > 0);
}

/** Its Herdr layout says it is out of reach. Pushed, so newer than the ssh list, which is polled. */
export function herdrOffline(layouts: readonly HerdrLayout[], machineId: string): boolean {
  return layouts.some((layout) => layout.state === "offline" && hasHerdrLayout(layout) && sshMachineId(layout.machine) === machineId);
}

/** Rows with the Herdr space each terminal is in. An unchanged row, or array, is returned as it is. */
export function herdrRows(rows: readonly TerminalSidebarRow[], layouts: readonly HerdrLayout[]): readonly TerminalSidebarRow[] {
  const spaceByRow = new Map<string, string>();
  for (const { spaces } of shownLayouts(layouts)) {
    const labels = herdrSpaceLabels(spaces);
    for (const space of spaces) {
      for (const terminal of space.tabs.flatMap((tab) => tab.terminals)) {
        const key = localRowKey(terminal);
        // The first place wins, as in herdrTabOf.
        if (!spaceByRow.has(key)) spaceByRow.set(key, labels.get(space.id)!);
      }
    }
  }
  const labelled = rows.map((row) => {
    const space = spaceByRow.get(row.key);
    return space === undefined || space === row.space ? row : { ...row, space };
  });
  return labelled.every((row, index) => row === rows[index]) ? rows : labelled;
}

/** Each machine's space labels in Herdr's order, by the machine's id in the sidebar. */
export function herdrSpaceOrder(layouts: readonly HerdrLayout[]): Record<string, readonly string[]> {
  return Object.fromEntries(layouts.filter(hasHerdrLayout)
    .map((layout) => [sshMachineId(layout.machine), [...herdrSpaceLabels(layout.spaces).values()]]));
}

/** Where Herdr shows a row's terminal, or null. */
export function herdrTabOf(layouts: readonly HerdrLayout[], rowKey: string): { machine: string; space: HerdrSpace; tab: HerdrTab } | null {
  for (const { machine, spaces } of shownLayouts(layouts)) {
    for (const space of spaces) {
      const tab = space.tabs.find(({ terminals }) => terminals.some((terminal) => localRowKey(terminal) === rowKey));
      if (tab) return { machine, space, tab };
    }
  }
  return null;
}

/** The label of the Herdr space a row's terminal is in, as its row has it when listed. */
export function herdrSpaceLabelOf(layouts: readonly HerdrLayout[], rowKey: string): string | undefined {
  const found = herdrTabOf(layouts, rowKey);
  const layout = layouts.find(({ machine }) => machine === found?.machine);
  return found && layout ? herdrSpaceLabels(layout.spaces).get(found.space.id) : undefined;
}
