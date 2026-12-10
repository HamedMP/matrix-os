import { closePane, leaves } from "@matrix-os/ui/terminal-pane-tree";
import { useTabs, type Tab } from "../../stores/tabs";
import { useShellSessions } from "../../stores/shell-sessions";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { runningProgram, useEndTerminalRequest } from "./EndTerminalDialog";
import type { StudioPaneDescription } from "./studio-pane-context";

export const STUDIO_CLOSE_TERMINAL_PANE = "matrix:studio-close-terminal-pane";

export function requestTerminalPaneClose(tab: Tab, closeWindow: () => void, describe?: (terminal: string) => StudioPaneDescription) {
  const origin = tab.sessionName;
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
  const currentTarget = () => {
    if (!isCurrentRuntimeGeneration(generation) || !useTabs.getState().tabs.some((item) => item.id === tab.id && item.sessionName === origin)) return false;
    const now = currentTree();
    return now ? leaves(now.root).some((leaf) => leaf.terminal === name && (!focus || leaf.id === focus.id)) : !focus;
  };
  const closeView = () => {
    if (!currentTarget()) return;
    const now = currentTree();
    const leaf = now && leaves(now.root).find((item) => item.terminal === name && (!focus || item.id === focus.id));
    const next = now && leaf && closePane(now, leaf.id);
    if (!next) { closeWindow(); return; }
    // The tab's root session also identifies it during the periodic gateway reconciliation.
    const nextOrigin = name === origin ? leaves(next.root)[0]!.terminal : origin;
    useStudioPaneTrees.getState().save(tab.id, { origin: nextOrigin, tab: next });
    if (nextOrigin !== origin) {
      useTabs.setState((state) => ({ tabs: state.tabs.map((item) => item.id === tab.id ? { ...item, sessionName: nextOrigin } : item) }));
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
