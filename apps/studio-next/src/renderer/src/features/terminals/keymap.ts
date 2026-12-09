import { IS_MAC, matchesKeys, type KeyLike } from "@/platform/keys";

/**
 * The Herdr terminal keymap (spec 2706 "Shortcuts (macOS)", `packages/contracts/src/terminal-keyboard.ts`
 * mac profile), as Studio command keys. Off macOS the pane keys use the contract's
 * standard profile (Ctrl+Shift+…), so Ctrl+letter stays with the program.
 */
export const TERMINAL_KEYS = {
  newTerminal: "mod+t",
  splitRight: IS_MAC ? "mod+d" : "ctrl+shift+d",
  splitDown: IS_MAC ? "mod+shift+d" : "ctrl+shift+e",
  zoom: IS_MAC ? "mod+shift+enter" : "ctrl+shift+enter",
  closePane: "mod+w",
  hidePane: "mod+shift+w",
  rename: "f2",
  nextPane: "mod+]",
  previousPane: "mod+[",
  picker: "mod+p",
  pickerAlt: "mod+shift+p",
  find: IS_MAC ? "mod+f" : "ctrl+shift+f",
  focus: (direction: "left" | "right" | "up" | "down") => `${IS_MAC ? "mod+alt" : "ctrl+shift"}+arrow${direction}`,
  swap: (direction: "left" | "right" | "up" | "down") => `${IS_MAC ? "mod+alt+shift" : "ctrl+alt+shift"}+arrow${direction}`,
  tab: (index: number) => `mod+${index}`,
} as const;

/** Window keys the shell owns, which a focused terminal must leave alone too. */
const SHELL_KEYS = ["mod+k", "mod+w", "ctrl+tab", "ctrl+shift+tab", "mod+b", "mod+alt+b", "mod+n"];

const DIRECTIONS = ["left", "right", "up", "down"] as const;
const ALL_KEYS: readonly string[] = [
  ...SHELL_KEYS,
  ...Object.values(TERMINAL_KEYS as Record<string, unknown>).filter((value): value is string => typeof value === "string"),
  ...DIRECTIONS.flatMap((direction) => [TERMINAL_KEYS.focus(direction), TERMINAL_KEYS.swap(direction)]),
  ...Array.from({ length: 9 }, (_, index) => TERMINAL_KEYS.tab(index + 1)),
];

const PLAIN_MOD = /^mod\+[^+]+$/;

/** Cmd+C, Cmd+V, Cmd+A (and Cmd+X) stay with the terminal (copy, paste, select all). */
const TERMINAL_OWNED_META = new Set(["c", "v", "a", "x"]);

/**
 * True when a key belongs to the window, so xterm must not handle it (or cancel it).
 * On macOS every other ⌘ chord is the window's: programs never receive ⌘.
 */
export function isAppShortcut(event: KeyLike & { type?: string }, isMac: boolean = IS_MAC): boolean {
  if (event.type && event.type !== "keydown") return false;
  if (isMac && event.metaKey && !TERMINAL_OWNED_META.has(event.key.toLowerCase())) return true;
  // Off macOS a plain Ctrl+letter is readline's (Ctrl+W, Ctrl+P, Ctrl+T...): only shifted chords are the window's.
  return ALL_KEYS.some((keys) => (isMac || !PLAIN_MOD.test(keys)) && matchesKeys(event, keys, isMac));
}
