// A theme and appearance as xterm.js options (spec 2772 T3, T5).
import type { TerminalAppearance } from "@matrix-os/contracts/terminal-appearance";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { contrastRatio } from "./contrast.js";

/** After the chosen font: Nerd Font symbols (Private Use Area prompt glyphs) before the system fallbacks. */
export const FALLBACK_TERMINAL_FONTS = ["Geist Mono", "Symbols Nerd Font Mono", "MesloLGS NF", "ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", "monospace"];

export interface XtermThemeOptions {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  black: string; red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; white: string;
  brightBlack: string; brightRed: string; brightGreen: string; brightYellow: string;
  brightBlue: string; brightMagenta: string; brightCyan: string; brightWhite: string;
}

export function xtermTheme(theme: TerminalTheme): XtermThemeOptions {
  return {
    background: theme.background,
    foreground: theme.foreground,
    cursor: theme.cursor,
    cursorAccent: theme.background,
    selectionBackground: theme.selection,
    ...theme.palette,
  };
}

/** A CSS font stack that falls back when the chosen font is missing. */
export function terminalFontStack(family: string): string {
  const quoted = (name: string) => (/^[a-z-]+$/.test(name) ? name : `"${name.replace(/"/g, "")}"`);
  return [family, ...FALLBACK_TERMINAL_FONTS.filter((font) => font !== family)].map(quoted).join(", ");
}

export function xtermOptions(appearance: TerminalAppearance, theme: TerminalTheme) {
  return {
    theme: xtermTheme(theme),
    fontFamily: terminalFontStack(appearance.font.family),
    fontSize: appearance.font.size,
    lineHeight: appearance.font.lineHeight,
    cursorStyle: appearance.cursor.style,
    cursorBlink: appearance.cursor.blink,
    scrollback: appearance.scrollbackLines,
    macOptionIsMeta: appearance.optionAsMeta,
    // Light looks keep text readable; dark looks render as designed.
    minimumContrastRatio: theme.base === "light" && contrastRatio(theme.foreground, theme.background) >= 4.5 ? 4.5 : 1,
  };
}
