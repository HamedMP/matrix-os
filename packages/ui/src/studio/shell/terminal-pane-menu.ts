import { Columns2, Pencil, RotateCcw, Rows2, X } from "lucide-react";
import type { MenuEntry, MenuSection } from "./Menu.js";

export interface TerminalPaneMenuActions {
  splitRight: () => void;
  splitDown: () => void;
  rename?: () => void;
  clearScrollback?: () => void;
  close?: () => void;
}

/**
 * The terminal pane's right-click menu (Figma 19.5 Popover `3113:60105`): one group, keys from the Herdr keymap.
 * An item a host cannot do is left out, never shown dead. Theme › arrives with the per-pane theme (19.5, WS-1).
 */
export function terminalPaneMenuSections(actions: TerminalPaneMenuActions): MenuSection[] {
  const items: MenuEntry[] = [
    { id: "split-right", label: "Split right", icon: Columns2, shortcut: "Mod+D", onSelect: actions.splitRight },
    { id: "split-down", label: "Split down", icon: Rows2, shortcut: "Mod+Shift+D", onSelect: actions.splitDown },
  ];
  if (actions.rename) items.push({ id: "rename", label: "Rename pane", icon: Pencil, onSelect: actions.rename });
  if (actions.clearScrollback) items.push({ id: "clear", label: "Clear scrollback", icon: RotateCcw, shortcut: "Mod+K", onSelect: actions.clearScrollback });
  if (actions.close) items.push({ id: "close", label: "Close pane", icon: X, shortcut: "Mod+W", onSelect: actions.close });
  return [{ id: "pane", items }];
}
