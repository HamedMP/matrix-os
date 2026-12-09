import type { StudioCommand } from "../registry/registries.js";
import { isMacPlatform } from "../primitives/primitive-model.js";

export interface ShortcutEntry { id: string; title: string; group: string; shortcut: string; /** Off macOS, when it differs (Herdr: Cmd+X → Ctrl+Shift+X). */ otherShortcut?: string }

/**
 * Studio's own keys in Figma 3b.12's groups (General, Tabs, Terminal panes), listed alongside every registered
 * command that has a shortcut (one source, R29). Terminal keys follow the Herdr keymap (spec 2706).
 */
export const STUDIO_CORE_SHORTCUTS: readonly ShortcutEntry[] = [
  { id: "studio.palette", title: "Command palette", group: "General", shortcut: "Mod+K" },
  { id: "studio.sidebar", title: "Toggle sidebar", group: "General", shortcut: "Mod+B" },
  { id: "studio.right-panel", title: "Toggle right panel", group: "General", shortcut: "Mod+Alt+B" },
  { id: "studio.sheet", title: "Shortcut sheet", group: "General", shortcut: "?" },
  { id: "studio.view-desktop", title: "Switch to Desktop", group: "General", shortcut: "Ctrl+Meta+1" },
  { id: "studio.view-canvas", title: "Switch to Canvas", group: "General", shortcut: "Ctrl+Meta+2" },
  { id: "studio.view-studio", title: "Switch to Studio", group: "General", shortcut: "Ctrl+Meta+3" },
  { id: "studio.new-terminal", title: "New terminal", group: "Tabs", shortcut: "Mod+T" },
  { id: "studio.tab-close", title: "Close tab", group: "Tabs", shortcut: "Mod+W" },
  { id: "studio.tab-n", title: "Go to tab 1–9", group: "Tabs", shortcut: "Mod+1" },
  { id: "studio.tab-next", title: "Next tab", group: "Tabs", shortcut: "Ctrl+Tab" },
  { id: "studio.tab-reopen", title: "Reopen closed tab", group: "Tabs", shortcut: "Mod+Shift+T" },
  { id: "terminal.split-right", title: "Split right", group: "Terminal panes", shortcut: "Mod+D", otherShortcut: "Ctrl+Shift+D" },
  { id: "terminal.split-down", title: "Split down", group: "Terminal panes", shortcut: "Mod+Shift+D", otherShortcut: "Ctrl+Shift+E" },
  { id: "terminal.focus", title: "Move focus", group: "Terminal panes", shortcut: "Mod+Alt+←→", otherShortcut: "Ctrl+Shift+←→" },
  { id: "terminal.zoom", title: "Zoom pane", group: "Terminal panes", shortcut: "Mod+Shift+Enter", otherShortcut: "Ctrl+Shift+Enter" },
  { id: "terminal.next", title: "Next terminal", group: "Terminal panes", shortcut: "Mod+]", otherShortcut: "Ctrl+Shift+]" },
  { id: "terminal.previous", title: "Previous terminal", group: "Terminal panes", shortcut: "Mod+[", otherShortcut: "Ctrl+Shift+[" },
  { id: "terminal.rename", title: "Rename terminal", group: "Terminal panes", shortcut: "F2" },
  { id: "terminal.find", title: "Find in terminal", group: "Terminal panes", shortcut: "Mod+F", otherShortcut: "Ctrl+Shift+F" },
];

/**
 * Keys a browser keeps for itself (close tab, new tab, reopen tab, new window): a page never receives them,
 * so Web Studio does not list them.
 */
export const BROWSER_RESERVED_SHORTCUTS: readonly string[] = ["Mod+W", "Mod+T", "Mod+Shift+T", "Mod+N"];

/** Every command with a shortcut, core first; filtered by a case-insensitive query over title and group. */
export function shortcutEntries(commands: readonly StudioCommand[], query = "", omit: readonly string[] = [], mac = isMacPlatform()): ShortcutEntry[] {
  const registered = commands.filter((command) => command.shortcut).map((command) => ({ id: command.id, title: command.title, group: command.group, shortcut: command.shortcut! }));
  const core = STUDIO_CORE_SHORTCUTS.map((entry) => (!mac && entry.otherShortcut ? { ...entry, shortcut: entry.otherShortcut } : entry));
  const all = [...core, ...registered].filter((entry) => !omit.includes(entry.shortcut));
  const q = query.trim().toLowerCase();
  return q ? all.filter((entry) => entry.title.toLowerCase().includes(q) || entry.group.toLowerCase().includes(q)) : all;
}

export function groupShortcuts(entries: readonly ShortcutEntry[]): Array<{ group: string; entries: ShortcutEntry[] }> {
  const groups = new Map<string, ShortcutEntry[]>();
  for (const entry of entries) groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry]);
  return [...groups.entries()].map(([group, list]) => ({ group, entries: list }));
}

/** `?` opens the sheet only outside text inputs. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== "string") return false;
  const el = target as HTMLElement;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || Boolean(el.closest?.(".xterm, [data-terminal]"));
}
