import { resolveShortcuts, type EffectiveShortcuts, type ShortcutActionId } from "@matrix-os/contracts/keyboard-shortcuts";

export type StudioKeyboardHost = "web" | "electron";
export type StudioCommandArgument = number | "left" | "right" | "up" | "down";

interface CatalogCommand {
  id: string;
  title: string;
  group: string;
  mac: string;
  other?: string;
  web?: string;
  webOther?: string;
  nativeAction?: ShortcutActionId;
  aliases?: readonly string[];
}

const CATALOG = [
  { id: "studio.palette", title: "Command palette", group: "General", mac: "Mod+K", other: "Ctrl+Shift+K", nativeAction: "nav.palette" },
  { id: "studio.tab-n", title: "Go to tab 1–9", group: "Tabs", mac: "Mod+1–9", web: "Alt+Shift+1–9" },
  { id: "studio.tab-close", title: "Close view", group: "Tabs", mac: "Mod+W", web: "Alt+Shift+W", nativeAction: "tabs.close" },
  { id: "terminal.end", title: "End terminal", group: "Terminal panes", mac: "Mod+Alt+W", nativeAction: "terminal.end" },
  { id: "studio.tab-next", title: "Next tab", group: "Tabs", mac: "Mod+Shift+]", other: "Ctrl+Alt+Shift+]", web: "Alt+Shift+]", nativeAction: "app.next", aliases: ["Ctrl+Tab"] },
  { id: "studio.tab-previous", title: "Previous tab", group: "Tabs", mac: "Mod+Shift+[", other: "Ctrl+Alt+Shift+[", web: "Alt+Shift+[", nativeAction: "app.previous", aliases: ["Ctrl+Shift+Tab"] },
  { id: "studio.next-needing-you", title: "Next item that needs you", group: "Attention", mac: "Mod+Shift+J", other: "Ctrl+Alt+Shift+J", nativeAction: "chat.new-thread" },
  { id: "studio.new-terminal", title: "New terminal", group: "Tabs", mac: "Mod+T", web: "Alt+Shift+T", nativeAction: "tabs.new" },
  { id: "tabs.new-chat", title: "New chat", group: "Tabs", mac: "Mod+N", web: "Alt+Shift+N", nativeAction: "tabs.new-context" },
  { id: "agents.new-session", title: "New agent session", group: "Agents", mac: "Mod+Shift+N", other: "Ctrl+Alt+Shift+N", web: "Ctrl+Alt+Shift+N" },
  { id: "files.new-folder", title: "New folder", group: "Files", mac: "Mod+Alt+N" },
  { id: "terminal.split-right", title: "Split right", group: "Terminal panes", mac: "Mod+\\", other: "Ctrl+Shift+\\" },
  { id: "terminal.focus", title: "Move pane focus", group: "Terminal panes", mac: "Mod+Alt+←↑↓→" },
  { id: "terminal.rename", title: "Rename terminal", group: "Terminal panes", mac: "F2" },
] as const satisfies readonly CatalogCommand[];

export type StudioKeyboardCommandId = (typeof CATALOG)[number]["id"];

export function studioKeyboardDefinition(id: string): CatalogCommand | undefined {
  return CATALOG.find((entry) => entry.id === id);
}

export function studioKeyboardShortcut(entry: CatalogCommand, host: StudioKeyboardHost, mac: boolean): string {
  if (host === "web") return (mac ? entry.web : entry.webOther ?? entry.web) ?? (mac ? entry.mac : entry.other ?? entry.mac);
  return mac ? entry.mac : entry.other ?? entry.mac;
}

export function studioKeyboardBindings(entry: CatalogCommand, host: StudioKeyboardHost, mac: boolean) {
  const shortcut = studioKeyboardShortcut(entry, host, mac);
  if (entry.id === "studio.tab-n") {
    return Array.from({ length: 9 }, (_, index) => ({ shortcut: shortcut.replace("1–9", String(index + 1)), argument: index + 1, native: host === "electron" }));
  }
  if (entry.id === "terminal.focus") {
    return (["left", "right", "up", "down"] as const).map((direction) => ({
      shortcut: shortcut.replace("←↑↓→", "Arrow" + direction[0]!.toUpperCase() + direction.slice(1)),
      argument: direction, native: false,
    }));
  }
  const native = host === "electron" && Boolean(entry.nativeAction) && !entry.aliases;
  return [{ shortcut, argument: undefined, native }, ...(host === "electron" ? (entry.aliases ?? []).map((key) => ({
    shortcut: key, argument: undefined, native: true,
  })) : [])];
}

/** Show the chords that the renderer and the native settings catalog actually own. */
export function studioKeyboardPresentation(
  entry: CatalogCommand, host: StudioKeyboardHost, mac: boolean, nativeBindings?: EffectiveShortcuts,
): readonly string[] {
  const renderer = studioKeyboardShortcut(entry, host, mac);
  if (host === "web") return [renderer];
  const platform = mac ? "mac" : "other";
  const native = nativeBindings ?? resolveShortcuts(null, platform);
  if (entry.id === "studio.tab-n") {
    const keys = Array.from({ length: 9 }, (_, i) => native[`app.switch-${(i + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`]);
    const defaults = studioKeyboardBindings(entry, host, mac);
    if (keys.every((keysForTab, i) => keysForTab.length === 1 && keysForTab[0] === defaults[i]?.shortcut.replace("Mod", mac ? "Cmd" : "Ctrl"))) {
      return [renderer];
    }
    return keys.flat();
  }
  if (!entry.nativeAction) return [renderer];
  return entry.aliases ? [renderer, ...native[entry.nativeAction]] : native[entry.nativeAction];
}

export function studioKeyboardNativeCommand(action: ShortcutActionId): { id: string; argument?: StudioCommandArgument } | undefined {
  const number = /^app\.switch-([1-9])$/.exec(action)?.[1];
  if (number) return { id: "studio.tab-n", argument: Number(number) };
  const entry = (CATALOG as readonly CatalogCommand[]).find(({ nativeAction }) => nativeAction === action);
  return entry ? { id: entry.id } : undefined;
}
