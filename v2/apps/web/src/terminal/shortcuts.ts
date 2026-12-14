import { modifierOf } from "../keyboard/keymap";
import { moveFocus, splitFocused, toggleZoom } from "./store";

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
