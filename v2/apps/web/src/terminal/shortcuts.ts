import { binding, modifierOf } from "../keyboard/keymap";

import { requestClose } from "./end-terminal";
import { moveFocus, nudgeSplit, selectedTab, splitFocused, toggleZoom, workspaceOf } from "./store";

const sessionKeys = /^(Digit[1-9]|KeyW)$/;

export const isPaneShortcut = (event: KeyboardEvent) =>
  event.metaKey ||
  (event.ctrlKey && !event.altKey && event.code === "Tab") ||
  (modifierOf(event) === binding("session") && sessionKeys.test(event.code));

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
  "⌘⇧Enter": (key) => toggleZoom(key),
  "⌘⌃ArrowLeft": (key) => nudgeSplit(key, "right", -0.05),
  "⌘⌃ArrowRight": (key) => nudgeSplit(key, "right", 0.05),
  "⌘⌃ArrowUp": (key) => nudgeSplit(key, "down", -0.05),
  "⌘⌃ArrowDown": (key) => nudgeSplit(key, "down", 0.05),
};

const focusActions: Readonly<Record<string, (key: string) => void>> = {
  "⌘BracketLeft": (key) => moveFocus(key, -1),
  "⌘BracketRight": (key) => moveFocus(key, 1),
};

export const focusedInTerminal = () =>
  document.activeElement instanceof HTMLElement && document.activeElement.closest(".xterm") !== null;

export const runPaneShortcut = (event: KeyboardEvent) => {
  if (!activeWorkspace || event.isComposing) return false;
  const combo = `${modifierOf(event)}${event.code}`;
  const action = paneActions[combo] ?? (focusedInTerminal() ? focusActions[combo] : undefined);
  if (!action) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) action(activeWorkspace);
  return true;
};

export const closeFocusedPane = () => {
  if (!activeWorkspace || !focusedInTerminal()) return false;
  const tab = selectedTab(workspaceOf(activeWorkspace));
  if (!tab) return false;
  requestClose(activeWorkspace, [tab.focused]);
  return true;
};

export const focusedPane = () => {
  if (!activeWorkspace) return null;
  const tab = selectedTab(workspaceOf(activeWorkspace));
  return tab ? { key: activeWorkspace, paneId: tab.focused } : null;
};
