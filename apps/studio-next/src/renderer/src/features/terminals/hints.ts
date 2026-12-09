import { formatKeys, IS_MAC, parseKeys } from "@/platform/keys";

/** Shortcut text as Figma writes it on macOS, ⌘ first ("⌘⇧D"); the platform's own form elsewhere. */
export function hintKeys(keys: string, isMac: boolean = IS_MAC): string {
  if (!isMac) return formatKeys(keys, false);
  const parsed = parseKeys(keys);
  const named: Record<string, string> = { enter: "↵", arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", tab: "⇥" };
  const key = named[parsed.key] ?? (parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key.toUpperCase());
  return `${parsed.ctrl ? "⌃" : ""}${parsed.mod ? "⌘" : ""}${parsed.alt ? "⌥" : ""}${parsed.shift ? "⇧" : ""}${key}`;
}
