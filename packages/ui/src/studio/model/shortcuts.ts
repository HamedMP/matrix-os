import { studioKeyboardBindings, studioKeyboardDefinition, studioKeyboardPresentation, type StudioCommandArgument, type StudioKeyboardHost } from "./keyboard-commands.js";
import type { EffectiveShortcuts } from "@matrix-os/contracts/keyboard-shortcuts";
import { terminalDefaultBindings, terminalKeyboardPlatform, type TerminalCommand } from "@matrix-os/contracts";
import type { StudioCommand } from "../registry/registries.js";
import { isMacPlatform } from "../primitives/primitive-model.js";

export interface ShortcutEntry { id: string; title: string; group: string; shortcut: string; alternatives?: readonly string[]; /** Off macOS, when it differs (Herdr: Cmd+X → Ctrl+Shift+X). */ otherShortcut?: string }

/**
 * Studio's own keys in Figma 3b.12's groups (General, Tabs, Terminal panes), listed alongside every registered
 * command that has a shortcut (one source, R29). Terminal keys follow the Herdr keymap (spec 2706).
 */
export const STUDIO_CORE_SHORTCUTS: readonly ShortcutEntry[] = [
  // Off macOS, Ctrl+K and Ctrl+B are the shell's (kill-line, back-char, tmux prefix), so Studio takes Ctrl+Shift (Herdr).
  { id: "studio.palette", title: "Command palette", group: "General", shortcut: "Mod+K", otherShortcut: "Ctrl+Shift+K" },
  { id: "studio.sidebar", title: "Toggle sidebar", group: "General", shortcut: "Mod+B", otherShortcut: "Ctrl+Shift+B" },
  { id: "studio.right-panel", title: "Toggle right panel", group: "General", shortcut: "Mod+Alt+B" },
  { id: "studio.sheet", title: "Shortcut sheet", group: "General", shortcut: "?" },
  // Live-only (not in Figma 3b.12): listed after Figma's groups.
  { id: "studio.view-desktop", title: "Switch to Desktop", group: "Views", shortcut: "Ctrl+Meta+1" },
  { id: "studio.view-canvas", title: "Switch to Canvas", group: "Views", shortcut: "Ctrl+Meta+2" },
  { id: "studio.view-studio", title: "Switch to Studio", group: "Views", shortcut: "Ctrl+Meta+3" },
  { id: "studio.new-terminal", title: "New terminal", group: "Tabs", shortcut: "Mod+T" },
  { id: "studio.tab-close", title: "Close tab", group: "Tabs", shortcut: "Mod+W" },
  { id: "studio.tab-n", title: "Go to tab 1–9", group: "Tabs", shortcut: "Mod+1" },
  { id: "studio.tab-next", title: "Next tab", group: "Tabs", shortcut: "Ctrl+Tab" },
  { id: "studio.tab-reopen", title: "Reopen closed tab", group: "Tabs", shortcut: "Mod+Shift+T" },
  // Split, focus and zoom are shown as the terminal binds them on this platform (terminalPaneShortcut).
  { id: "terminal.split-right", title: "Split right", group: "Terminal panes", shortcut: "Mod+D" },
  { id: "terminal.split-down", title: "Split down", group: "Terminal panes", shortcut: "Mod+Shift+D" },
  { id: "terminal.focus", title: "Move focus", group: "Terminal panes", shortcut: "Mod+Alt+←→" },
  { id: "terminal.zoom", title: "Zoom pane", group: "Terminal panes", shortcut: "Mod+Shift+Enter" },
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

/**
 * Figma L7.1 New… keys (Hamed via t14m, Dec 10, superseding program decision 41). Registrations use these tokens; the
 * New… menu, the sheet and dispatch show and bind them per platform (platformShortcut): off macOS New agent session is
 * Ctrl+Alt+Shift+N on both hosts (Ctrl+Shift+N is the browser's private window), New folder Ctrl+Alt+N, Open in new
 * window Ctrl+Alt+O.
 */
export const NEW_AGENT_SESSION_SHORTCUT = "Mod+Shift+N";
export const NEW_FOLDER_SHORTCUT = "Mod+Alt+N";
export const OPEN_IN_NEW_WINDOW_SHORTCUT = "Mod+Alt+O";

/**
 * A registered command's key on this platform. macOS keeps it as written; elsewhere bare Ctrl stays the shell's, so
 * Herdr's forms apply: Mod+X → Ctrl+Shift+X, Mod+Alt+X → Ctrl+Alt+X, Mod+Shift+X → Ctrl+Alt+Shift+X.
 */
export function platformShortcut(shortcut: string, mac = isMacPlatform()): string {
  if (mac || !shortcut.startsWith("Mod+")) return shortcut;
  if (shortcut.startsWith("Mod+Shift+")) return `Ctrl+Alt+Shift+${shortcut.slice(10)}`;
  if (shortcut.startsWith("Mod+Alt+")) return `Ctrl+Alt+${shortcut.slice(8)}`;
  return `Ctrl+Shift+${shortcut.slice(4)}`;
}

const PANE_COMMANDS: Partial<Record<string, TerminalCommand>> = {
  "terminal.split-right": "split-right",
  "terminal.split-down": "split-down",
  "terminal.focus": "focus-left",
  "terminal.zoom": "fullscreen",
};

function nativePlatform(): string {
  return globalThis.navigator?.platform ?? "";
}

/** A pane key exactly as the terminal binds it here (terminal-keyboard.ts, WS-1); null for keys it does not own. */
function terminalPaneShortcut(id: string, mac: boolean, platform: string): string | null {
  const command = PANE_COMMANDS[id];
  const binding = command ? terminalDefaultBindings("mac", terminalKeyboardPlatform(mac, platform))[command] : undefined;
  return binding ? binding.replace(/\+ArrowLeft$/, "+←→") : null;
}

function coreShortcut(entry: ShortcutEntry, mac: boolean, platform: string): string {
  return terminalPaneShortcut(entry.id, mac, platform) ?? (!mac && entry.otherShortcut ? entry.otherShortcut : entry.shortcut);
}

/** A Studio core key as this platform binds and shows it (sheet, status bar, hints). */
export function studioShortcut(id: string, mac = isMacPlatform(), platform = nativePlatform()): string {
  const entry = STUDIO_CORE_SHORTCUTS.find((candidate) => candidate.id === id);
  return entry ? coreShortcut(entry, mac, platform) : "";
}

interface ChordEvent { target?: EventTarget | null; key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

/** Whether the event is exactly this shortcut ("Mod+Alt+B", "Ctrl+Shift+K"): same modifiers, same physical key. */
export function matchesShortcut(event: ChordEvent, shortcut: string, mac = isMacPlatform()): boolean {
  const parts = shortcut.split("+");
  const key = parts.pop();
  if (!key) return false;
  const wants = { meta: false, ctrl: false, alt: false, shift: false };
  for (const part of parts) {
    if (part === "Mod") wants[mac ? "meta" : "ctrl"] = true;
    else if (part === "Meta" || part === "Cmd") wants.meta = true;
    else if (part === "Ctrl" || part === "Control") wants.ctrl = true;
    else if (part === "Alt" || part === "Option") wants.alt = true;
    else if (part === "Shift") wants.shift = true;
    else return false;
  }
  if (event.metaKey !== wants.meta || event.ctrlKey !== wants.ctrl || event.altKey !== wants.alt || event.shiftKey !== wants.shift) return false;
  // Match the physical key for letters and digits, so Shift or Alt variants of the character still match. An event
  // without a code (synthetic or IME) falls back to its character.
  if (/^[A-Za-z]$/.test(key)) return event.code ? event.code === `Key${key.toUpperCase()}` : event.key.toLowerCase() === key.toLowerCase();
  if (/^[0-9]$/.test(key)) return event.code ? event.code === `Digit${key}` : event.key === key;
  const punctuation: Readonly<Record<string, string>> = { "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash" };
  return event.code && punctuation[key] ? event.code === punctuation[key] : event.key === key;
}

export type StudioChordAction =
  | { type: "palette" }
  | { type: "sidebar" }
  | { type: "right-panel" }
  | { type: "tab"; index: number }
  | { type: "view"; view: "desktop" | "canvas" | "studio" };

/**
 * Studio's own chords, read before the terminal (t14m): the app's keys win, as in Herdr, and the terminal keeps every
 * other key. Off macOS the shell-colliding chords take their Ctrl+Shift form, so bare Ctrl+K / Ctrl+B reach the shell.
 */
export function studioChordAction(event: ChordEvent, mac = isMacPlatform()): StudioChordAction | null {
  if (event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey) {
    const view = /^Digit([1-3])$/.exec(event.code)?.[1];
    if (view) return { type: "view", view: (["desktop", "canvas", "studio"] as const)[Number(view) - 1]! };
  }
  if (matchesShortcut(event, studioShortcut("studio.palette", mac), mac)) return { type: "palette" };
  if (matchesShortcut(event, studioShortcut("studio.sidebar", mac), mac)) return { type: "sidebar" };
  if (matchesShortcut(event, studioShortcut("studio.right-panel", mac), mac)) return { type: "right-panel" };
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  if (mod && digit && !event.altKey && !event.shiftKey) return { type: "tab", index: Number(digit) };
  return null;
}

/** The registered, flag-on command whose shortcut (in this platform's form) the event presses; null for none. */
export function studioCommandForEvent<T extends Pick<StudioCommand, "shortcut" | "flag">>(event: ChordEvent, commands: readonly T[], isFlagOn: (flag: string) => boolean, mac = isMacPlatform()): T | null {
  if (!event.metaKey && !event.ctrlKey && !event.altKey) return null;
  return commands.find((command) => command.shortcut && (!command.flag || isFlagOn(command.flag)) && matchesShortcut(event, platformShortcut(command.shortcut, mac), mac)) ?? null;
}

export function studioRegisteredKeyboardAction(
  event: ChordEvent, commands: readonly StudioCommand[], host: StudioKeyboardHost,
  isFlagOn: (flag: string) => boolean, mac: boolean, deferToNativeCatalog = false,
): { command: StudioCommand; argument?: StudioCommandArgument } | null {
  for (const command of commands) {
    const entry = studioKeyboardDefinition(command.id);
    if (!entry || command.flag && !isFlagOn(command.flag)) continue;
    const binding = studioKeyboardBindings(entry, host, mac).find(({ shortcut, native }) => (!deferToNativeCatalog || !native) && matchesShortcut(event, shortcut, mac));
    const desktopPaletteKey = entry.id === "studio.palette" && host === "web" && !mac
      && !(event.target instanceof Element && event.target.closest(".xterm, [data-terminal]"))
      && matchesShortcut(event, "Ctrl+K", false);
    if ((binding || desktopPaletteKey) && command.canRun?.() !== false) return { command, argument: binding?.argument };
  }
  return null;
}

const CONTEXTUAL_PANE_KEYS = ["terminal.split-right", "terminal.focus", "terminal.rename"] as const;

/** Every command with a shortcut, core first; filtered by a case-insensitive query over title and group. */
export function shortcutEntries(commands: readonly StudioCommand[], query = "", omit: readonly string[] = [], mac = isMacPlatform(), platform = nativePlatform(), host?: StudioKeyboardHost, nativeBindings?: EffectiveShortcuts): ShortcutEntry[] {
  // A command that runs a core key from the palette (Toggle right panel) shares its id and is listed once, as core.
  const coreIds = new Set(STUDIO_CORE_SHORTCUTS.map((entry) => entry.id));
  const omitted = new Set(omit);
  // Pane handlers mount with the active terminal, while their documented keys belong on the sheet anywhere in Studio.
  const paneKeys = host ? CONTEXTUAL_PANE_KEYS.flatMap((id) => {
    const entry = studioKeyboardDefinition(id);
    return entry && !commands.some((command) => command.id === id) ? [entry] : [];
  }) : [];
  const presented: readonly Pick<StudioCommand, "id" | "title" | "group" | "shortcut">[] = [...commands, ...paneKeys];
  const registered = presented.flatMap((command): ShortcutEntry[] => {
    const keyboard = host ? studioKeyboardDefinition(command.id) : undefined;
    if (keyboard && host) {
      const [shortcut, ...alternatives] = studioKeyboardPresentation(keyboard, host, mac, nativeBindings);
      return shortcut ? [{ id: command.id, title: keyboard.title, group: keyboard.group, shortcut, alternatives }] : [];
    }
    return command.shortcut && !coreIds.has(command.id) && !omitted.has(command.shortcut)
      ? [{ id: command.id, title: command.title, group: command.group, shortcut: platformShortcut(command.shortcut, mac) }] : [];
  });
  const core = STUDIO_CORE_SHORTCUTS.filter((entry) => !omitted.has(entry.shortcut) && !(host && studioKeyboardDefinition(entry.id)))
    .map((entry) => ({ ...entry, shortcut: coreShortcut(entry, mac, platform) }));
  const all = [...core, ...registered];
  const q = query.trim().toLowerCase();
  return q ? all.filter((entry) => entry.title.toLowerCase().includes(q) || entry.group.toLowerCase().includes(q)) : all;
}

/** Figma 3b.12's groups, in its order; any other group (Views, Matrix, Brain…) follows in first-seen order. */
export const FIGMA_SHORTCUT_GROUPS: readonly string[] = ["General", "Attention", "Tabs", "Chat", "Terminal panes", "Computers"];

export function groupShortcuts(entries: readonly ShortcutEntry[]): Array<{ group: string; entries: ShortcutEntry[] }> {
  const groups = new Map<string, ShortcutEntry[]>();
  for (const entry of entries) groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry]);
  const rank = (group: string) => { const index = FIGMA_SHORTCUT_GROUPS.indexOf(group); return index < 0 ? FIGMA_SHORTCUT_GROUPS.length : index; };
  // Array sort is stable, so groups outside Figma's keep their first-seen order.
  return [...groups.entries()].map(([group, list]) => ({ group, entries: list })).sort((a, b) => rank(a.group) - rank(b.group));
}

/** A key the host binds outside the registry (Electron's Settings ⌘, from its own catalog), placed after `after`. */
export type HostShortcut = ShortcutEntry & { after?: string };

/** Inserts each host key after the entry it names (else at the end), so the sheet keeps Figma's row order. */
export function withHostShortcuts(entries: readonly ShortcutEntry[], host: readonly HostShortcut[]): ShortcutEntry[] {
  const merged = [...entries];
  for (const { after, ...entry } of host) {
    const index = after ? merged.findIndex((existing) => existing.id === after) : -1;
    merged.splice(index < 0 ? merged.length : index + 1, 0, entry);
  }
  return merged;
}

/** `?` opens the sheet only outside text inputs. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== "string") return false;
  const el = target as HTMLElement;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || Boolean(el.closest?.(".xterm, [data-terminal]"));
}

/** A modal or shortcut recorder owns its input while it is active. */
export function studioKeyboardModalOpen(): boolean {
  if (typeof document === "undefined") return false;
  return Array.from(document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')).some((element) =>
    !element.closest("[hidden], [inert], [aria-hidden=true]"));
}
