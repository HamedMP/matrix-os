import { Bot, Terminal } from "lucide-react";
import { defineFeature, type CommandDefinition, type ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";
import { useComputerFilter } from "@/shell/computer-filter";
import { hidePane, isTerminalTab, layoutOf, newTerminal, paneActions, preferredComputer, splitPane, TERMINAL_KIND } from "./actions";
import { hintKeys } from "./hints";
import { TERMINAL_KEYS } from "./keymap";
import { focusedLeaf, type Direction } from "./layout";
import { AgentMenu } from "./AgentMenu";
import { TerminalPicker } from "./Picker";
import { useTerminalRows } from "./sessions";
import { cycleTerminal } from "./nav";
import { useTerminals } from "./store";
import { TerminalKeys } from "./TerminalKeys";
import { TerminalSurface } from "./TerminalSurface";
import { SpawnDialogHost, useSpawnDialog } from "./SpawnDialog";

/**
 * Terminals (spec 2706, Figma 3b.1 / 4.1 / 6.7): every computer's real terminals in the
 * Studio tree, tabs of split panes with Herdr's keys, ⌘P to jump to any terminal.
 * Ids kept for other features: the "terminal" surface kind and the "terminal.new" command.
 */

const onTerminal = (ctx: ShellContext) => isTerminalTab(ctx.activeTab);
const withTab = (run: (tabId: string) => void) => (ctx: ShellContext) => {
  if (!isTerminalTab(ctx.activeTab)) return;
  layoutOf(ctx.activeTab);
  run(ctx.activeTab.id);
};

const DIRECTIONS: readonly Direction[] = ["left", "right", "up", "down"];

const commands: CommandDefinition[] = [
  {
    id: "terminal.new", title: "New terminal", keys: TERMINAL_KEYS.newTerminal, group: "Terminals",
    run: (ctx) => newTerminal(ctx, preferredComputer(ctx, useComputerFilter.getState().slot)),
  },
  {
    id: "terminal.new-agent", title: "New agent terminal…", group: "Terminals",
    run: (ctx) => useTerminals.setState({ agentMenu: preferredComputer(ctx, useComputerFilter.getState().slot) }),
  },
  {
    // Figma 80.1: spawn an agent beside the focused pane (or in a tab), with its labels and lifetime.
    id: "terminal.spawn", title: "Open new… (split, tab, space or computer)", group: "Terminals",
    run: (ctx) => {
      const tab = ctx.activeTab;
      const layout = isTerminalTab(tab) ? layoutOf(tab) : null;
      const leaf = layout ? focusedLeaf(layout) : null;
      useSpawnDialog.getState().show(tab && leaf ? { tabId: tab.id, leafId: leaf.id, target: leaf.target } : null);
    },
  },
  { id: "terminal.find-any", title: "Find a terminal", keys: TERMINAL_KEYS.picker, group: "Terminals", run: () => useTerminals.setState({ pickerOpen: true }) },
  { id: "terminal.find-any-alt", title: "Find a terminal", keys: TERMINAL_KEYS.pickerAlt, group: "Terminals", hidden: true, run: () => useTerminals.setState({ pickerOpen: true }) },
  {
    id: "terminal.split-right", title: "Split right", keys: TERMINAL_KEYS.splitRight, group: "Panes", enabled: onTerminal,
    run: (ctx) => (isTerminalTab(ctx.activeTab) && layoutOf(ctx.activeTab) ? splitPane(ctx, ctx.activeTab.id, "right") : undefined),
  },
  {
    id: "terminal.split-down", title: "Split down", keys: TERMINAL_KEYS.splitDown, group: "Panes", enabled: onTerminal,
    run: (ctx) => (isTerminalTab(ctx.activeTab) && layoutOf(ctx.activeTab) ? splitPane(ctx, ctx.activeTab.id, "down") : undefined),
  },
  { id: "terminal.zoom", title: "Zoom pane", keys: TERMINAL_KEYS.zoom, group: "Panes", enabled: onTerminal, run: withTab(paneActions.zoom) },
  { id: "terminal.next-pane", title: "Next terminal", keys: TERMINAL_KEYS.nextPane, group: "Terminals", run: (ctx) => cycleTerminal(ctx, 1) },
  { id: "terminal.previous-pane", title: "Previous terminal", keys: TERMINAL_KEYS.previousPane, group: "Terminals", run: (ctx) => cycleTerminal(ctx, -1) },
  ...DIRECTIONS.map((direction): CommandDefinition => ({
    id: `terminal.focus-${direction}`, title: `Focus pane ${direction}`, keys: TERMINAL_KEYS.focus(direction), group: "Panes", hidden: true, enabled: onTerminal,
    run: withTab((tabId) => paneActions.focusDirection(tabId, direction)),
  })),
  ...DIRECTIONS.map((direction): CommandDefinition => ({
    id: `terminal.swap-${direction}`, title: `Swap pane ${direction}`, keys: TERMINAL_KEYS.swap(direction), group: "Panes", hidden: true, enabled: onTerminal,
    run: withTab((tabId) => paneActions.swap(tabId, direction)),
  })),
  {
    id: "terminal.rename", title: "Rename terminal", keys: TERMINAL_KEYS.rename, group: "Terminals", enabled: onTerminal,
    run: withTab((tabId) => {
      const layout = useTerminals.getState().layouts[tabId];
      if (layout) useTerminals.setState({ renaming: focusedLeaf(layout).id });
    }),
  },
  {
    id: "terminal.find", title: "Find in terminal", keys: TERMINAL_KEYS.find, group: "Terminals", enabled: onTerminal,
    run: withTab((tabId) => useTerminals.setState({ findTab: useTerminals.getState().findTab === tabId ? null : tabId })),
  },
  { id: "terminal.hide-pane", title: "Hide pane (keeps running)", keys: TERMINAL_KEYS.hidePane, group: "Panes", enabled: onTerminal, run: (ctx) => { if (ctx.activeTab) hidePane(ctx, ctx.activeTab.id); } },
  ...Array.from({ length: 9 }, (_, index): CommandDefinition => ({
    id: `tab.go-${index + 1}`, title: `Go to tab ${index + 1}`, keys: TERMINAL_KEYS.tab(index + 1), group: "Tabs", hidden: true,
    run: () => {
      const tabs = useWorkspace.getState().tabs;
      // ⌘9 is always the last tab, as in browsers and Herdr.
      const tab = index === 8 ? tabs[tabs.length - 1] : tabs[index];
      if (tab) useWorkspace.getState().activateTab(tab.id);
    },
  })),
];

export default defineFeature({
  id: "terminals",
  surfaces: {
    [TERMINAL_KIND]: { icon: Terminal, component: TerminalSurface },
  },
  commands,
  sessions: { id: "terminals", useRows: useTerminalRows },
  overlays: [TerminalPicker, AgentMenu, TerminalKeys, SpawnDialogHost],
  newTab: [
    { id: "terminals.new", label: "Terminal", icon: Terminal, order: 10, hint: hintKeys(TERMINAL_KEYS.newTerminal), run: (ctx, computer) => { void newTerminal(ctx, computer); } },
    { id: "terminals.agent", label: "Agent in a terminal…", icon: Bot, order: 11, run: (_ctx, computer) => { useTerminals.setState({ agentMenu: computer }); } },
  ],
});
