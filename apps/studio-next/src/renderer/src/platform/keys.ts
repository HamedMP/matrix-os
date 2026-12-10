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

const ARROWS: Record<string, string> = { arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓" };

function keyLabel(key: string, isMac: boolean): string {
  if (key.length === 1) return key.toUpperCase();
  if (key === "enter") return isMac ? "↵" : "Enter";
  if (key === "tab") return isMac ? "⇥" : "Tab";
  if (key === "escape") return "esc";
  if (key === "backspace") return isMac ? "⌫" : "Backspace";
  if (ARROWS[key]) return ARROWS[key]!;
  return key.length > 1 && /^f\d{1,2}$/.test(key) ? key.toUpperCase() : key;
}

/**
 * One label per key, as the shortcut sheet draws them (Figma 3b.12: separate Kbd chips).
 * macOS follows the Figma order ⌃ ⌥ ⌘ ⇧ key ("⌘ ⇧ C"); elsewhere Ctrl, Alt, Shift, key.
 */
export function keyTokens(keys: string, isMac: boolean): string[] {
  const p = parseKeys(keys);
  const key = keyLabel(p.key, isMac);
  if (isMac) return [p.ctrl ? "⌃" : "", p.alt ? "⌥" : "", p.mod ? "⌘" : "", p.shift ? "⇧" : "", key].filter(Boolean);
  return [p.mod || p.ctrl ? "Ctrl" : "", p.alt ? "Alt" : "", p.shift ? "Shift" : "", key].filter(Boolean);
}

/** "mod+shift+d" -> "⌘⇧D" on macOS (Figma 3b.9), "Ctrl+Shift+D" elsewhere. */
export function formatKeys(keys: string, isMac: boolean): string {
  return keyTokens(keys, isMac).join(isMac ? "" : "+");
}

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
