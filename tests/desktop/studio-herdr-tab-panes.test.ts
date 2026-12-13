// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { leaves, singlePaneTab, splitPane } from "@matrix-os/ui/terminal-pane-tree";
import type { SidebarRow } from "@matrix-os/ui/studio";
import { useStudioPaneTrees } from "@desktop/renderer/src/stores/studio/studio-pane-trees";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { seedStudioPaneGroup, showStudioMainTerminal, useStudioMainTerminal } from "@desktop/renderer/src/features/studio/studio-main-terminal";
import { openStudioRow, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";

// Hamed 2026-12-13: each agent running in a Herdr pane became its own Matrix tab. Opening any pane of a Herdr
// tab must show the whole tab with its panes, focused on the one opened, in the main area and as a tab.
// Faults caught: a lone pane shown instead of its tab, the wrong pane focused, and an owner's own layout
// being replaced.

const orchestrator = "local:ci/t1";
const worker = "local:ci/t2";

beforeEach(() => {
  useStudioTabsView.getState().setMounted(true);
  useStudioPaneTrees.setState({ trees: {}, order: [] });
  useTabs.setState({ tabs: [], activeTabId: null });
  useStudioMainTerminal.setState({ selection: null });
});
afterEach(() => { useStudioTabsView.getState().setMounted(false); });

const terminalsIn = (tabId: string) => leaves(useStudioPaneTrees.getState().trees[tabId]!.tab.root).map((leaf) => leaf.terminal);
const focusedIn = (tabId: string) => {
  const saved = useStudioPaneTrees.getState().trees[tabId]!;
  return leaves(saved.tab.root).find((leaf) => leaf.id === saved.tab.focus)?.terminal;
};

describe("Herdr tab panes open together", () => {
  it("shows every pane of the Herdr tab in the main area, focused on the pane opened", () => {
    seedStudioPaneGroup([orchestrator, worker]);
    showStudioMainTerminal(worker, "worker", "t:ssh:ci:ci/t2");
    const shown = useStudioMainTerminal.getState().selection!.tab.id;
    expect(terminalsIn(shown)).toEqual([orchestrator, worker]);
    expect(focusedIn(shown)).toBe(worker);
  });

  it("opens the whole Herdr tab when a pane is opened as a tab", () => {
    seedStudioPaneGroup([orchestrator, worker]);
    const row = { type: "session", key: "s:ssh:ci:ci/t2", depth: 1, computerId: "ssh:ci", projectId: "", session: { id: "ci/t2", title: "worker" } } as unknown as SidebarRow;
    openStudioRow(row, "computer:main");
    const tabId = useTabs.getState().activeTabId!;
    expect(terminalsIn(tabId)).toEqual(expect.arrayContaining([orchestrator, worker]));
    expect(focusedIn(tabId)).toBe(worker);
  });

  it("keeps a layout the owner already has for those panes", () => {
    useTabs.getState().openTab({ kind: "terminal", title: "mine", sessionName: worker });
    const tabId = useTabs.getState().activeTabId!;
    const solo = singlePaneTab(worker, () => crypto.randomUUID());
    const mine = splitPane(solo, solo.focus, "down", orchestrator, () => crypto.randomUUID())!;
    useStudioPaneTrees.getState().save(tabId, { origin: worker, tab: mine });
    seedStudioPaneGroup([orchestrator, worker]);
    expect(Object.keys(useStudioPaneTrees.getState().trees)).toEqual([tabId]);
    expect(useStudioPaneTrees.getState().trees[tabId]!.tab).toEqual(mine);
  });

  it("does nothing for a single pane", () => {
    seedStudioPaneGroup([worker]);
    expect(useStudioPaneTrees.getState().trees).toEqual({});
  });
});
