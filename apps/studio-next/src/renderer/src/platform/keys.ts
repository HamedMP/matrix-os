/** Keyboard shortcut strings: "mod+t", "mod+shift+d", "ctrl+tab", "mod+[" (mod = ⌘ on macOS, Ctrl elsewhere). */
export interface ParsedKeys { key: string; mod: boolean; ctrl: boolean; shift: boolean; alt: boolean }

export function parseKeys(keys: string): ParsedKeys {
  const parts = keys.toLowerCase().split("+");
  let key = parts.pop() ?? "";
  if (key === "") { parts.pop(); key = "+"; }
  return { key, mod: parts.includes("mod"), ctrl: parts.includes("ctrl"), shift: parts.includes("shift"), alt: parts.includes("alt") };
}

export interface KeyLike { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }

export function matchesKeys(event: KeyLike, keys: string, isMac: boolean): boolean {
  const want = parseKeys(keys);
  if (want.shift !== event.shiftKey || want.alt !== event.altKey) return false;
  if (isMac) {
    if (want.mod !== event.metaKey || want.ctrl !== event.ctrlKey) return false;
  } else if ((want.mod || want.ctrl) !== event.ctrlKey || event.metaKey) {
    // Off macOS both "mod" and "ctrl" are the Ctrl key.
    return false;
  }
  const key = event.key.toLowerCase();
  // Shift and Alt change event.key ("{" for shift+[); fall back to the physical key.
  const physical = event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.code?.startsWith("Digit") ? event.code.slice(5) : undefined;
  return key === want.key || physical === want.key || (want.key === "enter" && key === "enter");
}

/** "mod+shift+d" -> "⌘⇧D" on macOS, "Ctrl+Shift+D" elsewhere. */
export function formatKeys(keys: string, isMac: boolean): string {
  const p = parseKeys(keys);
  const key = p.key.length === 1 ? p.key.toUpperCase() : p.key === "enter" ? (isMac ? "↵" : "Enter") : p.key === "tab" ? "Tab" : p.key;
  if (isMac) return `${p.ctrl ? "⌃" : ""}${p.alt ? "⌥" : ""}${p.shift ? "⇧" : ""}${p.mod ? "⌘" : ""}${key}`;
  return [p.mod || p.ctrl ? "Ctrl" : "", p.alt ? "Alt" : "", p.shift ? "Shift" : "", key].filter(Boolean).join("+");
}

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
