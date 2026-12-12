import type { StudioCommand } from "../registry/registries.js";

export interface ShortcutEntry { id: string; title: string; group: string; shortcut: string }

/** Studio's own keys, listed alongside every registered command that has a shortcut (one source, R29). */
export const STUDIO_CORE_SHORTCUTS: readonly ShortcutEntry[] = [
  { id: "studio.palette", title: "Command palette", group: "Navigation", shortcut: "Mod+K" },
  { id: "studio.sheet", title: "Keyboard shortcuts", group: "Navigation", shortcut: "?" },
  { id: "studio.sidebar", title: "Toggle sidebar", group: "Layout", shortcut: "Mod+B" },
  { id: "studio.right-panel", title: "Toggle right panel", group: "Layout", shortcut: "Mod+Alt+B" },
  { id: "studio.view-desktop", title: "Switch to Desktop", group: "Views", shortcut: "Ctrl+Meta+1" },
  { id: "studio.view-canvas", title: "Switch to Canvas", group: "Views", shortcut: "Ctrl+Meta+2" },
  { id: "studio.view-studio", title: "Switch to Studio", group: "Views", shortcut: "Ctrl+Meta+3" },
  { id: "studio.tab-n", title: "Go to tab 1–8 (9 = last)", group: "Tabs", shortcut: "Mod+1" },
  { id: "studio.tab-close", title: "Close tab", group: "Tabs", shortcut: "Mod+W" },
  { id: "studio.tab-reopen", title: "Reopen closed tab", group: "Tabs", shortcut: "Mod+Shift+T" },
  { id: "studio.new-terminal", title: "New terminal", group: "Create", shortcut: "Mod+T" },
];

/**
 * Keys a browser keeps for itself (close tab, new tab, reopen tab, new window): a page never receives them,
 * so Web Studio does not list them.
 */
export const BROWSER_RESERVED_SHORTCUTS: readonly string[] = ["Mod+W", "Mod+T", "Mod+Shift+T", "Mod+N"];

/** Every command with a shortcut, core first; filtered by a case-insensitive query over title and group. */
export function shortcutEntries(commands: readonly StudioCommand[], query = "", omit: readonly string[] = []): ShortcutEntry[] {
  const registered = commands.filter((command) => command.shortcut).map((command) => ({ id: command.id, title: command.title, group: command.group, shortcut: command.shortcut! }));
  const all = [...STUDIO_CORE_SHORTCUTS, ...registered].filter((entry) => !omit.includes(entry.shortcut));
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
