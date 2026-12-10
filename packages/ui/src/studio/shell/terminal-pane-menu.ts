import { Columns2, Pencil, RotateCcw, Rows2, X } from "lucide-react";
import { terminalDefaultBindings } from "@matrix-os/contracts";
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
/** Each item's key; null shows none. Defaults are Electron's (⌘D, ⌘⇧D, ⌘K, ⌘W). */
export type TerminalPaneMenuKeys = Record<"splitRight" | "splitDown" | "clear" | "close", string | null>;

const ELECTRON_KEYS: TerminalPaneMenuKeys = { splitRight: "Mod+D", splitDown: "Mod+Shift+D", clear: "Mod+K", close: "Mod+W" };

/** Web: the browser keeps ⌘W/⌘K and Ctrl+D is the shell's EOF, so the menu names the Herdr pane bindings and no key for clear or close. */
export function webTerminalPaneMenuKeys(mac: boolean): TerminalPaneMenuKeys {
  const bindings = terminalDefaultBindings("mac", mac);
  return { splitRight: bindings["split-right"] ?? null, splitDown: bindings["split-down"] ?? null, clear: null, close: null };
}

export function terminalPaneMenuSections(actions: TerminalPaneMenuActions, keys: TerminalPaneMenuKeys = ELECTRON_KEYS): MenuSection[] {
  const key = (value: string | null) => (value ? { shortcut: value } : {});
  const items: MenuEntry[] = [
    { id: "split-right", label: "Split right", icon: Columns2, ...key(keys.splitRight), onSelect: actions.splitRight },
    { id: "split-down", label: "Split down", icon: Rows2, ...key(keys.splitDown), onSelect: actions.splitDown },
  ];
  if (actions.rename) items.push({ id: "rename", label: "Rename pane", icon: Pencil, onSelect: actions.rename });
  if (actions.clearScrollback) items.push({ id: "clear", label: "Clear scrollback", icon: RotateCcw, ...key(keys.clear), onSelect: actions.clearScrollback });
  if (actions.close) items.push({ id: "close", label: "Close pane", icon: X, ...key(keys.close), onSelect: actions.close });
  return [{ id: "pane", items }];
}
