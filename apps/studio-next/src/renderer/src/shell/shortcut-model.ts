import type { CommandDefinition } from "@/platform/feature";
import { keyTokens } from "@/platform/keys";

/**
 * The shortcut sheet (Figma 3b.12 `3038:3642`) built from what is really bound: every command
 * with keys, grouped into the Figma columns. Nothing is listed that doesn't work.
 */
export interface SheetRow { id: string; title: string; keys: string[] }
export interface SheetGroup { title: string; rows: SheetRow[] }

/** Feature `group` -> sheet group. A command's own `sheetGroup` wins. */
const GROUP_OF: Record<string, string> = {
  General: "General", View: "General", Settings: "General", "Go to": "General",
  Tabs: "Tabs", Terminals: "Tabs",
  Panes: "Terminal panes", "Terminal panes": "Terminal panes",
  Attention: "Attention", Chat: "Chat", Computers: "Computers",
  Files: "Files & browser", Browser: "Files & browser",
};

/** Columns in Figma order; groups not named here join the shortest column. */
export const SHEET_COLUMNS: readonly (readonly string[])[] = [
  ["General", "Attention", "Files & browser"],
  ["Tabs", "Chat"],
  ["Terminal panes", "Computers"],
];

/** Row order inside a group, as in Figma; unknown ids follow in registration order. */
const ORDER = [
  "palette.open", "settings.open", "sidebar.toggle", "panel.toggle", "shortcuts.open",
  "attention.next", "agents.activity", "chat.approve",
  "terminal.new", "chat.new", "tab.close", "tab.go", "tab.next", "tab.reopen",
  "chat.stop", "chat.model", "chat.mention",
  "terminal.split-right", "terminal.split-down", "terminal.move-focus", "terminal.zoom", "terminal.search-output",
  "computers.switch", "computers.reconnect",
];

const TAB_GO = /^tab\.go-[1-9]$/;
const PANE_CYCLE = new Set(["terminal.next-pane", "terminal.previous-pane"]);
/** Where Figma 3552:1201 names or places a row differently from the command's own title and group. */
const SHEET_AS: Record<string, { title?: string; group?: string }> = {
  "settings.open": { title: "Settings" },
  "chat.new": { group: "Tabs" },
};

export function buildSheet(commands: readonly CommandDefinition[], isMac: boolean, query = ""): SheetGroup[] {
  const rows = new Map<string, SheetRow & { group: string; order: number }>();
  commands.forEach((command, index) => {
    if (!command.keys) return;
    const as = SHEET_AS[command.id];
    const group = command.sheetGroup ?? as?.group ?? GROUP_OF[command.group ?? ""] ?? command.group ?? "General";
    // Families collapse into one row, as Figma draws them.
    if (TAB_GO.test(command.id)) {
      if (!rows.has("tab.go")) rows.set("tab.go", { id: "tab.go", title: "Go to tab 1–9", keys: [...keyTokens(command.keys, isMac).slice(0, -1), "1…9"], group: "Tabs", order: index });
      return;
    }
    if (PANE_CYCLE.has(command.id)) {
      if (!rows.has("terminal.move-focus")) rows.set("terminal.move-focus", { id: "terminal.move-focus", title: "Move focus", keys: [...keyTokens(command.keys, isMac).slice(0, -1), "[ ]"], group: "Terminal panes", order: index });
      return;
    }
    if (command.hidden && command.id !== "palette.open") return;
    if (rows.has(command.id)) return;
    rows.set(command.id, {
      id: command.id,
      title: command.sheetTitle ?? as?.title ?? command.title,
      keys: command.sheetKeys ? command.sheetKeys.split(" ") : keyTokens(command.keys, isMac),
      group,
      order: index,
    });
  });

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rank = (id: string) => { const at = ORDER.indexOf(id); return at === -1 ? ORDER.length : at; };
  const groups = new Map<string, SheetRow[]>();
  for (const row of [...rows.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.order - b.order)) {
    const text = `${row.title} ${row.group}`.toLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    const list = groups.get(row.group) ?? [];
    list.push({ id: row.id, title: row.title, keys: row.keys });
    groups.set(row.group, list);
  }
  return [...groups.entries()].map(([title, list]) => ({ title, rows: list }));
}

/** Lays groups into three columns: Figma's placement first, the rest into the shortest column. */
export function sheetColumns(groups: readonly SheetGroup[]): SheetGroup[][] {
  const columns: SheetGroup[][] = SHEET_COLUMNS.map((names) => names.flatMap((name) => groups.filter((group) => group.title === name)));
  const placed = new Set(SHEET_COLUMNS.flat());
  for (const group of groups) {
    if (placed.has(group.title)) continue;
    const size = (column: SheetGroup[]) => column.reduce((sum, entry) => sum + entry.rows.length + 1, 0);
    columns.reduce((best, column) => (size(column) < size(best) ? column : best)).push(group);
  }
  return columns;
}
