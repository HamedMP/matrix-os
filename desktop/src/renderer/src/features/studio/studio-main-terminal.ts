import { create } from "zustand";
import { balancedPaneTab, leaves } from "@matrix-os/ui/terminal-pane-tree";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { useTabs, type Tab } from "../../stores/tabs";

interface StudioMainTerminal {
  tab: Tab;
  rowKey: string;
  anchorTabId: string | null;
  generation: number;
}

export const useStudioMainTerminal = create<{ selection: StudioMainTerminal | null }>()(() => ({ selection: null }));

export function activeStudioMainTerminal(selection: StudioMainTerminal | null, activeTabId: string | null) {
  return selection?.anchorTabId === activeTabId && isCurrentRuntimeGeneration(selection.generation) ? selection : null;
}

function mainPaneId(generation: number, origin: string): string {
  return `studio-main:${generation}:${origin}`;
}

/** Reuse the most recently touched tree containing this exact session in the current runtime. */
export function showStudioMainTerminal(sessionName: string, title: string, rowKey: string): void {
  const generation = captureRuntimeGeneration();
  const { activeTabId, tabs } = useTabs.getState();
  const panes = useStudioPaneTrees.getState();
  let origin = sessionName;
  for (const id of [...panes.order].reverse()) {
    const saved = panes.trees[id];
    if (!saved || (id !== mainPaneId(generation, saved.origin) && !tabs.some((tab) => tab.id === id && tab.sessionName === saved.origin))) continue;
    const leaf = leaves(saved.tab.root).find((candidate) => candidate.terminal === sessionName);
    if (!leaf) continue;
    origin = saved.origin;
    const mainId = mainPaneId(generation, origin);
    if (mainId !== id || leaf.id !== saved.tab.focus) {
      panes.save(mainId, { origin, tab: { ...saved.tab, focus: leaf.id, zoom: null } });
    }
    break;
  }
  useStudioMainTerminal.setState({
    selection: { generation, anchorTabId: activeTabId, rowKey,
      tab: { id: mainPaneId(generation, origin), sessionName: origin, kind: "terminal", title, closable: true } },
  });
}

/** An explicit tab opened from the main area starts with its current panes and exact focused session. */
export function copyMainTerminalLayout(source: StudioMainTerminal, tabId: string, sessionName: string): void {
  const panes = useStudioPaneTrees.getState();
  const saved = panes.trees[source.tab.id];
  if (!saved) return;
  const leaf = leaves(saved.tab.root).find((candidate) => candidate.terminal === sessionName);
  if (leaf) panes.save(tabId, { origin: sessionName, tab: { ...saved.tab, focus: leaf.id, zoom: null } });
}

/** Trees the current runtime still shows: a main-area tree or an open terminal tab's tree. */
function liveTrees(generation: number) {
  const { tabs } = useTabs.getState();
  return Object.entries(useStudioPaneTrees.getState().trees).filter(([id, saved]) => (
    id === mainPaneId(generation, saved.origin) || tabs.some((tab) => tab.id === id && tab.sessionName === saved.origin)));
}

/**
 * Herdr parity (Hamed 2026-12-13): a Herdr tab's panes open together. Seeds one layout holding every pane, laid
 * out like Herdr's splits, unless a layout the owner already has shows all of them.
 */
export function seedStudioPaneGroup(sessionNames: readonly string[]): void {
  const group = [...new Set(sessionNames)];
  if (group.length < 2) return;
  const generation = captureRuntimeGeneration();
  const covered = liveTrees(generation).some(([, saved]) => {
    const shown = new Set(leaves(saved.tab.root).map((leaf) => leaf.terminal));
    return group.every((name) => shown.has(name));
  });
  if (covered) return;
  const tab = balancedPaneTab(group, () => crypto.randomUUID());
  if (tab) useStudioPaneTrees.getState().save(mainPaneId(generation, group[0]!), { origin: group[0]!, tab });
}

/** A tab opened for one pane of a seeded group starts with the group's layout, focused on that pane. */
export function copyStudioPaneGroup(tabId: string, sessionName: string): void {
  const panes = useStudioPaneTrees.getState();
  if (panes.trees[tabId]) return;
  const generation = captureRuntimeGeneration();
  for (const id of [...panes.order].reverse()) {
    const saved = panes.trees[id];
    if (!saved || id !== mainPaneId(generation, saved.origin)) continue;
    const leaf = leaves(saved.tab.root).find((candidate) => candidate.terminal === sessionName);
    if (!leaf) continue;
    panes.save(tabId, { origin: sessionName, tab: { ...saved.tab, focus: leaf.id, zoom: null } });
    return;
  }
}
