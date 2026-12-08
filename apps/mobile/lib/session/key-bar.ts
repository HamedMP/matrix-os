import { buildTerminalControlSequence } from "@/lib/terminal-state";

/** M/Key accessory bar `3211:470`: two pages of seven keys (spec 2794 MB-V2). */
export type KeyBarKey =
  | "stop" | "escape" | "tab" | "ctrl" | "up" | "down" | "page"
  | "home" | "end" | "shift-tab" | "paste" | "left" | "right";

export const KEY_BAR_PAGES: readonly (readonly KeyBarKey[])[] = [
  ["stop", "escape", "tab", "ctrl", "up", "down", "page"],
  ["home", "end", "shift-tab", "paste", "left", "right", "page"],
];

export const KEY_LABELS: Record<KeyBarKey, string> = {
  stop: "Stop", escape: "esc", tab: "tab", ctrl: "ctrl", up: "↑", down: "↓", page: "1/2",
  home: "Home", end: "End", "shift-tab": "⇧tab", paste: "Paste", left: "←", right: "→",
};

export const KEY_A11Y: Record<KeyBarKey, string> = {
  stop: "Stop (control C)", escape: "Escape", tab: "Tab", ctrl: "Control", up: "Up arrow", down: "Down arrow", page: "More keys",
  home: "Home", end: "End", "shift-tab": "Shift tab", paste: "Paste", left: "Left arrow", right: "Right arrow",
};

/** Keys that repeat while held. */
export const REPEATING_KEYS: ReadonlySet<KeyBarKey> = new Set(["up", "down", "left", "right"]);
export const KEY_REPEAT_DELAY_MS = 350;
export const KEY_REPEAT_INTERVAL_MS = 60;

/** The bytes a key sends; null for keys that act on the bar (ctrl, page) or need the clipboard (paste). */
export function keyBytes(key: KeyBarKey): string | null {
  switch (key) {
    case "stop": return buildTerminalControlSequence("ctrl-c");
    case "escape": return buildTerminalControlSequence("escape");
    case "tab": return buildTerminalControlSequence("tab");
    case "shift-tab": return buildTerminalControlSequence("shift-tab");
    case "up": return buildTerminalControlSequence("arrow-up");
    case "down": return buildTerminalControlSequence("arrow-down");
    case "left": return buildTerminalControlSequence("arrow-left");
    case "right": return buildTerminalControlSequence("arrow-right");
    case "home": return "\x1b[H";
    case "end": return "\x1b[F";
    case "ctrl":
    case "page":
    case "paste":
      return null;
    default: {
      const never: never = key;
      return never;
    }
  }
}
