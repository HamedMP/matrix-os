import { closePane, leaves } from "@matrix-os/ui/terminal-pane-tree";
import { useTabs, type Tab } from "../../stores/tabs";
import { useShellSessions } from "../../stores/shell-sessions";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { runningProgram, useEndTerminalRequest } from "./EndTerminalDialog";
import type { StudioPaneDescription } from "./studio-pane-context";

export const STUDIO_CLOSE_TERMINAL_PANE = "matrix:studio-close-terminal-pane";

/** Aggregate tabs own their selected session outside the shared tab record. */
export interface StudioPaneCloseOrigin {
  current(): string | undefined;
  replace(sessionName: string): void;
}

export function requestTerminalPaneClose(tab: Tab, closeWindow: () => void, describe?: (terminal: string) => StudioPaneDescription, aggregate?: StudioPaneCloseOrigin) {
  const origin = aggregate ? aggregate.current() : tab.sessionName;
  if (!origin) return;
  const generation = captureRuntimeGeneration();
  const currentTree = () => {
    const saved = useStudioPaneTrees.getState().trees[tab.id];
    return saved?.origin === origin ? saved.tab : undefined;
  };
  const tree = currentTree();
  const focus = tree && leaves(tree.root).find((leaf) => leaf.id === tree.focus);
  if (tree && !focus) return;
  const name = focus?.terminal ?? origin;
  const currentTab = () => isCurrentRuntimeGeneration(generation) && useTabs.getState().tabs.find((item) => item.id === tab.id);
  const currentOrigin = () => {
    const live = currentTab();
    return live ? aggregate ? aggregate.current() : live.sessionName : undefined;
  };
  const currentTarget = () => {
    if (currentOrigin() !== origin) return false;
    const now = currentTree();
    return now ? leaves(now.root).some((leaf) => leaf.terminal === name && (!focus || leaf.id === focus.id)) : !focus;
  };
  const closeView = () => {
    if (!currentTab()) return;
    const now = currentTree();
    if (currentOrigin() !== origin && !(aggregate && now)) return;
    if (!now) {
      if (!focus && currentOrigin() === origin) closeWindow();
      return;
    }
    // The target may have been hidden or replaced while End was in flight.
    const leaf = leaves(now.root).find((item) => item.terminal === name && (!focus || item.id === focus.id));
    if (!leaf) return;
    const next = closePane(now, leaf.id);
    if (!next) { if (currentOrigin() === origin) closeWindow(); return; }
    // The tab's root session also identifies it during the periodic gateway reconciliation.
    const nextOrigin = name === origin ? leaves(next.root)[0]!.terminal : origin;
    useStudioPaneTrees.getState().save(tab.id, { origin: nextOrigin, tab: next });
    if (nextOrigin !== origin && currentOrigin() === origin) {
      if (aggregate) aggregate.replace(nextOrigin);
      else useTabs.setState((state) => ({ tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, sessionName: nextOrigin } : item) }));
    }
  };

  const pane = describe?.(name);
  const session = useShellSessions.getState().sessions.find((item) => item.name === name);
  const busy = pane?.status === "working" || pane?.status === "needs-you";
  const program = pane?.program?.name ?? (busy ? pane?.agent ?? "A program" : session && runningProgram(session));
  if (!program) { closeView(); return; }
  useEndTerminalRequest.getState().request({
    tabId: tab.id, sessionName: name, program, title: session?.subtitle || pane?.title || tab.title,
    shortcut: { currentTarget, closeView },
  });
}
