import { modifierOf } from "../keyboard/keymap";
import { toast } from "@mos/ui/lib/toast";

import { closePane, moveFocus, openTab, selectedTab, splitFocused, toggleZoom, workspaceOf } from "./store";
import { panesOf } from "./tree";

export const isPaneShortcut = (event: KeyboardEvent) =>
  event.metaKey || (event.ctrlKey && !event.altKey && event.code === "Tab");

let activeWorkspace: string | null = null;

export const setActiveWorkspace = (key: string | null) => {
  activeWorkspace = key;
};

export const releaseActiveWorkspace = (key: string) => {
  if (activeWorkspace === key) activeWorkspace = null;
};

const paneActions: Readonly<Record<string, (key: string) => void>> = {
  "⌘KeyD": (key) => splitFocused(key, "right"),
  "⌘⇧KeyD": (key) => splitFocused(key, "down"),
  "⌘BracketLeft": (key) => moveFocus(key, -1),
  "⌘BracketRight": (key) => moveFocus(key, 1),
  "⌘⇧Enter": (key) => toggleZoom(key),
};

export const runPaneShortcut = (event: KeyboardEvent) => {
  if (!activeWorkspace || event.isComposing) return false;
  const action = paneActions[`${modifierOf(event)}${event.code}`];
  if (!action) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) action(activeWorkspace);
  return true;
};

const focusedInTerminal = () =>
  document.activeElement instanceof HTMLElement && document.activeElement.closest(".xterm") !== null;

export const noteStillRunning = () =>
  toast({
    id: "terminal-still-running",
    title: "Still running in the background",
    body: "⌘⇧T reopens it. To stop it for good, use End terminal (⏻) or ⌥⌘W.",
    tone: "info",
  });

export const closeFocusedPane = () => {
  if (!activeWorkspace || !focusedInTerminal()) return false;
  const tab = selectedTab(workspaceOf(activeWorkspace));
  if (!tab || panesOf(tab.tree).length < 2) return false;
  const running = workspaceOf(activeWorkspace).panes[tab.focused]?.sessionId;
  closePane(activeWorkspace, tab.focused, true);
  if (running) noteStillRunning();
  return true;
};

export const focusedPane = () => {
  if (!activeWorkspace) return null;
  const tab = selectedTab(workspaceOf(activeWorkspace));
  return tab ? { key: activeWorkspace, paneId: tab.focused } : null;
};

export const reopenLastClosed = (key: string) => {
  const pane = workspaceOf(key).background[0];
  if (!pane) return false;
  openTab(key, pane);
  return true;
};
