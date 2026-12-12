// Shared rules for theme imports (spec 2772 T7, "Imported files"): size and
// depth caps, no entity expansion, no includes followed. Parsers return themes
// without ids; the server assigns ids and re-validates everything.
import { TERMINAL_ANSI_KEYS, TerminalThemeSchema, type TerminalAnsiKey, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { contrastRatio } from "../contrast.js";

export const MAX_IMPORT_FILE_BYTES = 1024 * 1024;

export type ImportedTheme = Omit<TerminalTheme, "id" | "source"> & { source: "imported" };

export class ThemeImportError extends Error {
  readonly reason: "too_large" | "unsupported" | "invalid" | "unsafe";
  constructor(reason: "too_large" | "unsupported" | "invalid" | "unsafe") {
    super(`theme import failed: ${reason}`);
    this.name = "ThemeImportError";
    this.reason = reason;
  }
}

export function assertImportSize(text: string): void {
  if (text.length > MAX_IMPORT_FILE_BYTES) throw new ThemeImportError("too_large");
}

export function hex(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) return `#${trimmed.split("").map((c) => c + c).join("").toUpperCase()}`;
  return undefined;
}

/** A theme from its parts; missing ANSI colours are refused, missing chrome colours derived. */
export function buildImportedTheme(input: {
  name: string;
  background?: string;
  foreground?: string;
  cursor?: string;
  selection?: string;
  ansi: Partial<Record<TerminalAnsiKey, string>>;
}): ImportedTheme {
  const palette = {} as Record<TerminalAnsiKey, string>;
  for (const key of TERMINAL_ANSI_KEYS) {
    const value = input.ansi[key] ?? input.ansi[key.replace(/^bright(\w)/, (_, c: string) => c.toLowerCase()) as TerminalAnsiKey];
    if (!value) throw new ThemeImportError("invalid");
    palette[key] = value;
  }
  const background = input.background ?? palette.black;
  const foreground = input.foreground ?? palette.white;
  const name = input.name.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 64) || "Imported theme";
  const theme = {
    name,
    base: contrastRatio("#000000", background) > contrastRatio("#FFFFFF", background) ? "light" as const : "dark" as const,
    palette,
    background,
    foreground,
    cursor: input.cursor ?? foreground,
    selection: input.selection ?? palette.brightBlack,
    source: "imported" as const,
  };
  const parsed = TerminalThemeSchema.omit({ id: true }).safeParse(theme);
  if (!parsed.success) throw new ThemeImportError("invalid");
  return theme;
}

export function nameFromFile(fileName: string): string {
  return fileName.replace(/^.*[\\/]/, "").replace(/\.(itermcolors|ya?ml|conf|json)$/i, "").replace(/[-_]+/g, " ").trim();
}
