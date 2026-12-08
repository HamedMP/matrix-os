// Terminal themes (spec 2772 T1, T6, T7). WS-1 owns this file.
import { z } from "zod/v4";

export const TerminalColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const TerminalThemeIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const TERMINAL_ANSI_KEYS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;
export type TerminalAnsiKey = (typeof TERMINAL_ANSI_KEYS)[number];

export const TerminalPaletteSchema = z.object(
  Object.fromEntries(TERMINAL_ANSI_KEYS.map((key) => [key, TerminalColorSchema])) as Record<TerminalAnsiKey, typeof TerminalColorSchema>,
).strict();
export type TerminalPalette = z.infer<typeof TerminalPaletteSchema>;

export const TerminalThemeSourceSchema = z.enum(["builtin", "user", "imported", "plugin"]);

export const TerminalThemeSchema = z.object({
  id: TerminalThemeIdSchema,
  name: z.string().min(1).max(64).regex(/^[^\u0000-\u001f\u007f<>]+$/),
  base: z.enum(["light", "dark"]),
  palette: TerminalPaletteSchema,
  background: TerminalColorSchema,
  foreground: TerminalColorSchema,
  cursor: TerminalColorSchema,
  selection: TerminalColorSchema,
  source: TerminalThemeSourceSchema,
}).strict();
export type TerminalTheme = z.infer<typeof TerminalThemeSchema>;
