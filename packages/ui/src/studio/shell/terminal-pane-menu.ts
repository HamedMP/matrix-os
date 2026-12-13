import { Check, Circle, Columns2, Palette, Pencil, RotateCcw, Rows2, Settings, X } from "lucide-react";
import { terminalDefaultBindings } from "@matrix-os/contracts";
import { BUILTIN_TERMINAL_THEMES, xtermTheme } from "@matrix-os/terminal-themes";
import type { MenuEntry, MenuSection } from "./Menu.js";

export const STUDIO_SPLIT_FOCUSED_PANE = "matrix:studio-split-focused-pane";

/** Ask the named Studio terminal surface to split the pane it currently owns. */
export function splitStudioFocusedPane(surfaceId: string): void {
  window.dispatchEvent(new CustomEvent(STUDIO_SPLIT_FOCUSED_PANE, { detail: surfaceId }));
}

export const studioPaneThemeChoices = BUILTIN_TERMINAL_THEMES.filter(({ id }) =>
  id === "paper" || id === "midnight" || id === "high-contrast",
);

const builtInPaneThemes = new Map(BUILTIN_TERMINAL_THEMES.map((theme) => [theme.id, xtermTheme(theme)]));

export function studioPaneXtermTheme(id?: string | null) {
  return id ? builtInPaneThemes.get(id) : undefined;
}

interface PaneThemeChoices {
  defaultName: string;
  overrideId: string | null;
  choices: readonly { id: string; name: string }[];
  onSelect(id: string | null): void;
  onEdit?: () => void;
}

export interface TerminalPaneMenuActions {
  theme?: PaneThemeChoices;
  splitRight: () => void;
  splitDown: () => void;
  rename?: () => void;
  clearScrollback?: () => void;
  close?: () => void;
  end?: () => void;
}

/**
 * The terminal pane's right-click menu (Figma 19.5 Popover `3113:60105`): one group, keys from the Herdr keymap.
 * Each host supplies the actions available on the selected pane.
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
  if (actions.theme) {
    const theme = actions.theme;
    const selectedId = theme.choices.some(({ id }) => id === theme.overrideId) ? theme.overrideId : null;
    const selectTheme = (id: string | null, label: string): MenuEntry => ({
      id: id === null ? "use-default" : `look-${id}`, label,
      checked: id === selectedId,
      icon: id === selectedId ? Check : Circle,
      onSelect: () => theme.onSelect(id),
    });
    const children = [
      selectTheme(null, `Use default · ${theme.defaultName}`),
      ...theme.choices.map(({ id, name }) => selectTheme(id, name)),
    ];
    if (theme.onEdit) children.push({ id: "edit-themes", label: "Edit themes…", icon: Settings, onSelect: theme.onEdit });
    items.push({ id: "theme", label: "Theme", icon: Palette, children, onSelect: () => undefined });
  }
  if (actions.clearScrollback) items.push({ id: "clear", label: "Clear scrollback", icon: RotateCcw, ...key(keys.clear), onSelect: actions.clearScrollback });
  if (actions.close) items.push({ id: "close", label: "Close pane", icon: X, ...key(keys.close), onSelect: actions.close });
  if (actions.end) items.push({ id: "end", label: "Close terminal", icon: X, shortcut: "Mod+Shift+W", onSelect: actions.end });
  return [{ id: "pane", items }];
}
