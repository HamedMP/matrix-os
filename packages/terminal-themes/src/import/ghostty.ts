// Ghostty theme files and config (`key = value`). `config-file` includes and
// `theme =` references are never followed (T7); only colours are read.
import { TERMINAL_ANSI_KEYS } from "@matrix-os/contracts/terminal-themes";
import { assertImportSize, buildImportedTheme, hex, ThemeImportError, type ImportedTheme } from "./common.js";

const MAX_LINES = 5_000;

export function parseGhosttyTheme(text: string, name: string): ImportedTheme {
  assertImportSize(text);
  const values = new Map<string, string>();
  const ansi: Partial<Record<(typeof TERMINAL_ANSI_KEYS)[number], string>> = {};
  for (const raw of text.split(/\r?\n/).slice(0, MAX_LINES)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");
    if (key === "palette") {
      const match = /^(\d{1,2})\s*=\s*(\S+)$/.exec(value);
      const index = match ? Number(match[1]) : -1;
      const color = match ? hex(match[2]) : undefined;
      if (index >= 0 && index < 16 && color) ansi[TERMINAL_ANSI_KEYS[index]!] = color;
      continue;
    }
    values.set(key, value);
  }
  if (Object.keys(ansi).length === 0 && !values.has("background")) throw new ThemeImportError("unsupported");
  return buildImportedTheme({
    name,
    background: hex(values.get("background")),
    foreground: hex(values.get("foreground")),
    cursor: hex(values.get("cursor-color")),
    selection: hex(values.get("selection-background")),
    ansi,
  });
}
