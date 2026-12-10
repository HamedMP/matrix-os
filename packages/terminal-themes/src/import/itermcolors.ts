// iTerm2 colour presets (.itermcolors): an XML plist of "Ansi N Color" and
// "Background/Foreground/Cursor/Selection Color" dicts with 0–1 components.
import { TERMINAL_ANSI_KEYS } from "@matrix-os/contracts/terminal-themes";
import { buildImportedTheme, ThemeImportError, type ImportedTheme } from "./common.js";
import { parsePlistXml, type PlistValue } from "./plist-xml.js";

function component(color: { [key: string]: PlistValue }, key: string): number {
  const value = color[key];
  if (typeof value !== "number" || value < 0 || value > 1.0001) throw new ThemeImportError("invalid");
  return Math.round(Math.min(1, value) * 255);
}

export function itermColor(value: PlistValue | undefined): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const channels = [component(value, "Red Component"), component(value, "Green Component"), component(value, "Blue Component")];
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** A dict of iTerm2 colour keys (a preset file, or one profile from the iTerm2 preferences). */
export function themeFromItermColors(colors: { [key: string]: PlistValue }, name: string): ImportedTheme {
  const ansi: Partial<Record<(typeof TERMINAL_ANSI_KEYS)[number], string>> = {};
  TERMINAL_ANSI_KEYS.forEach((key, index) => {
    const color = itermColor(colors[`Ansi ${index} Color`]);
    if (color) ansi[key] = color;
  });
  return buildImportedTheme({
    name,
    background: itermColor(colors["Background Color"]),
    foreground: itermColor(colors["Foreground Color"]),
    cursor: itermColor(colors["Cursor Color"]),
    selection: itermColor(colors["Selection Color"]),
    ansi,
  });
}

export function parseItermColors(text: string, name: string): ImportedTheme {
  const root = parsePlistXml(text);
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new ThemeImportError("invalid");
  return themeFromItermColors(root, name);
}
