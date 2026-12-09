import type { ShellContext } from "@/platform/feature";
import { useComputersStore } from "@/platform/use-computers";
import { isTerminalTab, layoutOf, openTerminal } from "./actions";
import { focusedLeaf } from "./layout";
import { factsKey, type TerminalFacts } from "./model";
import { visibleFacts } from "./sessions";
import { useTerminals } from "./store";

/**
 * ⌘] / ⌘[ (spec 2706 "Shortcuts"): the next or previous terminal in sidebar order. A terminal
 * already on screen gets focus in its pane, so in a split this moves focus pane to pane.
 * Sidebar order: computers in inventory order, a computer's own terminals before its projects',
 * then each workspace's tab order.
 */
export function sidebarOrder(all: Record<string, TerminalFacts>, computers: readonly string[]): TerminalFacts[] {
  const rank = (slot: string) => { const at = computers.indexOf(slot); return at < 0 ? computers.length : at; };
  return [...visibleFacts(all)].sort((a, b) =>
    rank(a.computer) - rank(b.computer)
    || Number(Boolean(a.projectId)) - Number(Boolean(b.projectId))
    || (a.projectId ?? "").localeCompare(b.projectId ?? "")
    || (a.order ?? 1e9) - (b.order ?? 1e9)
    || a.name.localeCompare(b.name));
}

/** The terminal `delta` steps from `current` in `order`, wrapping; from nowhere, the first or last. */
export function stepFrom(order: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (order.length === 0) return null;
  const at = current ? order.indexOf(current) : -1;
  if (at < 0) return delta > 0 ? order[0]! : order[order.length - 1]!;
  return order[(at + delta + order.length) % order.length]!;
}

export function cycleTerminal(ctx: ShellContext, delta: 1 | -1): void {
  const { facts } = useTerminals.getState();
  const order = sidebarOrder(facts, useComputersStore.getState().computers.map((computer) => computer.slot));
  const layout = isTerminalTab(ctx.activeTab) ? layoutOf(ctx.activeTab) : null;
  const leaf = layout ? focusedLeaf(layout).target : null;
  const current = leaf ? factsKey(leaf.computer, leaf.workspaceId, leaf.tabId) : null;
  const nextKey = stepFrom(order.map((entry) => entry.key), current, delta);
  const next = order.find((entry) => entry.key === nextKey);
  if (next && next.key !== current) openTerminal(ctx, { computer: next.computer, workspaceId: next.workspaceId, tabId: next.tabId });
}
