import { create } from "zustand";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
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
