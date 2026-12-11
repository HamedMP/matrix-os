import { formatShortcut } from "@matrix-os/ui/studio";

export type WebStudioTerminalAction = "rename" | "find" | "new-terminal" | "close" | "end-terminal" | "new-chat";

interface KeyLike { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

/**
 * Web Studio's Herdr keys (spec 2706). A browser keeps ⌘T / ⌘W / ⌘N (and Ctrl+Shift+T/W/N), and ⌃T / ⌃W / ⌃N
 * belong to the shell, so Web uses ⌥⇧T new terminal, ⌥⇧W close (the terminal keeps running) and ⌥⇧N new chat.
 * F2 renames; ⌘F finds on macOS (Ctrl+F stays the shell's forward-char elsewhere).
 */
export function webStudioTerminalKey(event: KeyLike, mac: boolean): WebStudioTerminalAction | null {
  if (event.key === "F2" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) return "rename";
  if (mac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.code === "KeyF") return "find";
  // Off macOS the sheet's Ctrl+Shift+F finds (plain Ctrl+F stays the shell's forward-char).
  if (!mac && event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && event.code === "KeyF") return "find";
  if (event.code === "KeyW" && event.altKey && !event.shiftKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return "end-terminal";
  if (event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey) {
    if (event.code === "KeyT") return "new-terminal";
    if (event.code === "KeyW") return "close";
    if (event.code === "KeyN") return "new-chat";
  }
  return null;
}

/** The Web alternates, as the hint row shows them. */
export function webStudioTerminalHints(mac: boolean): Array<{ keys: string; label: string }> {
  return [
    { keys: formatShortcut("Alt+Shift+T", mac), label: "new terminal" },
    { keys: formatShortcut("Alt+Shift+W", mac), label: "close" },
  ];
}
