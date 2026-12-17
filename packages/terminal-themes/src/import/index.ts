// "From a file…" (spec 2772 T7): the same pure parsers on Web and Electron.
import { parseBase16 } from "./base16.js";
import { nameFromFile, ThemeImportError, type ImportedTheme } from "./common.js";
import { parseGhosttyTheme } from "./ghostty.js";
import { parseItermColors } from "./itermcolors.js";

export * from "./base16.js";
export * from "./common.js";
export * from "./ghostty.js";
export * from "./itermcolors.js";
export * from "./plist-xml.js";

export type ThemeFileResult =
  | { ok: true; fileName: string; theme: ImportedTheme }
  | { ok: false; fileName: string; reason: ThemeImportError["reason"] };

/** Picks the parser by name and content; a bad file is reported, never thrown. */
export function parseThemeFile(fileName: string, text: string): ThemeFileResult {
  const name = nameFromFile(fileName);
  try {
    let theme: ImportedTheme;
    if (/\.itermcolors$/i.test(fileName) || text.trimStart().startsWith("<?xml")) theme = parseItermColors(text, name);
    else if (/\.ya?ml$/i.test(fileName) || /^\s*base00\s*:/m.test(text)) theme = parseBase16(text, name);
    else theme = parseGhosttyTheme(text, name);
    return { ok: true, fileName, theme };
  } catch (error: unknown) {
    if (error instanceof ThemeImportError) return { ok: false, fileName, reason: error.reason };
    console.warn("[terminal-themes] import parser failed:", error instanceof Error ? error.name : "unknown_error");
    return { ok: false, fileName, reason: "invalid" };
  }
}
