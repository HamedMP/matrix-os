import type { CommandDefinition } from "@/platform/feature";
import { parseKeys } from "@/platform/keys";

/**
 * 3g.11 Settings · Shortcuts (`3049:14827`): every command that has keys, grouped as Figma groups
 * them, with the person's own bindings layered on top. Overrides map a command id to new keys, or to
 * "" when the person cleared the binding. Pure, so the rules are unit-tested.
 */
export type Overrides = Readonly<Record<string, string>>;

type Command = Pick<CommandDefinition, "id" | "title" | "keys" | "group" | "hidden"> & { sheetGroup?: string; sheetTitle?: string };

export interface ShortcutRow { id: string; title: string; keys: string | null; defaultKeys: string | null; changed: boolean }
export interface ShortcutGroup { title: string; rows: ShortcutRow[] }

const GROUP_OF: Record<string, string> = {
  Tabs: "Tabs", Terminals: "Tabs", Panes: "Terminal panes", "Terminal panes": "Terminal panes", Chat: "Chat",
  Attention: "Attention", Computers: "Computers", Files: "Files & browser", Browser: "Files & browser",
};
const GROUP_ORDER = ["Tabs", "Terminal panes", "Chat", "Attention", "Computers", "Files & browser", "General"];
/** Families shown once elsewhere (⌘1…9) are left out of the editable list. */
const SKIP = /^tab\.go-[1-9]$/;

export function effectiveKeys(command: Pick<CommandDefinition, "id" | "keys">, overrides: Overrides): string | null {
  if (Object.hasOwn(overrides, command.id)) return overrides[command.id] || null;
  return command.keys ?? null;
}

export function shortcutGroups(commands: readonly Command[], overrides: Overrides, query = ""): ShortcutGroup[] {
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, ShortcutRow[]>();
  for (const command of commands) {
    if (SKIP.test(command.id)) continue;
    const keys = effectiveKeys(command, overrides);
    const changed = Object.hasOwn(overrides, command.id);
    if (!keys && !changed && !command.keys) continue;
    const title = command.sheetTitle ?? command.title;
    if (needle && !title.toLowerCase().includes(needle)) continue;
    const group = GROUP_OF[command.sheetGroup ?? command.group ?? ""] ?? "General";
    const rows = groups.get(group) ?? [];
    rows.push({ id: command.id, title, keys, defaultKeys: command.keys ?? null, changed });
    groups.set(group, rows);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (GROUP_ORDER.indexOf(a) + 100) % 100 - (GROUP_ORDER.indexOf(b) + 100) % 100)
    .map(([title, rows]) => ({ title, rows }));
}

/** Normalised keys so "Mod+Shift+D" and "shift+mod+d" compare equal. */
export function normalizeKeys(keys: string): string {
  const parsed = parseKeys(keys);
  return [parsed.mod && "mod", parsed.ctrl && "ctrl", parsed.alt && "alt", parsed.shift && "shift", parsed.key].filter(Boolean).join("+");
}

/** The command that already uses `keys` (after overrides), other than `self`. */
export function conflictFor(keys: string, self: string, commands: readonly Command[], overrides: Overrides): Command | null {
  const want = normalizeKeys(keys);
  return commands.find((command) => command.id !== self && effectiveKeys(command, overrides) !== null && normalizeKeys(effectiveKeys(command, overrides)!) === want) ?? null;
}

export interface KeyEventLike { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

/**
 * Keys from a key press while recording, or null while only modifiers are down. A binding needs ⌘/Ctrl
 * or Alt, unless it is a function key, so typing in terminals and fields stays untouched.
 */
export function keysFromEvent(event: KeyEventLike, isMac: boolean): string | null {
  if (["Meta", "Control", "Alt", "Shift", "CapsLock", "Fn"].includes(event.key)) return null;
  const code = event.code ?? "";
  const key = code.startsWith("Key") ? code.slice(3).toLowerCase() : code.startsWith("Digit") ? code.slice(5) : event.key.toLowerCase() === " " ? "space" : event.key.toLowerCase();
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const ctrl = isMac && event.ctrlKey;
  const fn = /^f([1-9]|1[0-2])$/.test(key);
  if (!mod && !ctrl && !event.altKey && !fn) return null;
  return [mod && "mod", ctrl && "ctrl", event.altKey && "alt", event.shiftKey && "shift", key].filter(Boolean).join("+");
}

/** Kbd tokens in Figma's order (⌘ ⇧ A on macOS, Ctrl Shift A elsewhere). */
export function keyTokensFor(keys: string, isMac: boolean): string[] {
  const parsed = parseKeys(keys);
  const key = parsed.key.length === 1 ? parsed.key.toUpperCase() : { enter: isMac ? "↵" : "Enter", tab: "Tab", space: "Space", escape: "Esc", arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→", backspace: "⌫" }[parsed.key] ?? parsed.key.toUpperCase();
  if (isMac) return [parsed.mod && "⌘", parsed.ctrl && "⌃", parsed.alt && "⌥", parsed.shift && "⇧", key].filter((token): token is string => Boolean(token));
  return [(parsed.mod || parsed.ctrl) && "Ctrl", parsed.alt && "Alt", parsed.shift && "Shift", key].filter((token): token is string => Boolean(token));
}
