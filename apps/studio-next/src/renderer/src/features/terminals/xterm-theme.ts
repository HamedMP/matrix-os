import type { ITheme } from "@xterm/xterm";

/**
 * The xterm theme from the Figma terminal tokens (`term/*`, Light and Dark). Read from
 * the live CSS variables so it follows the app theme without a second source of colours.
 */
export function terminalTheme(root: HTMLElement = document.documentElement): ITheme {
  const style = getComputedStyle(root);
  const v = (name: string) => style.getPropertyValue(`--${name}`).trim();
  const dark = root.dataset.theme === "dark";
  const fg = v("term-fg");
  const dim = v("term-dim");
  return {
    background: v("term-bg"),
    foreground: fg,
    cursor: fg,
    cursorAccent: v("term-bg"),
    selectionBackground: v("tint-info") || v("sidebar-selected"),
    selectionForeground: fg,
    black: dark ? dim : fg,
    brightBlack: dim,
    red: v("term-red"),
    brightRed: v("term-red"),
    green: v("term-green"),
    brightGreen: v("term-green"),
    yellow: v("term-yellow"),
    brightYellow: v("term-yellow"),
    blue: v("term-blue"),
    brightBlue: v("term-blue"),
    magenta: v("term-magenta"),
    brightMagenta: v("term-magenta"),
    cyan: v("term-cyan"),
    brightCyan: v("term-cyan"),
    white: dark ? fg : dim,
    brightWhite: fg,
  };
}

/** Figma Studio/mono-13: Geist Mono 13/20. */
export const TERMINAL_FONT = {
  fontFamily: "'Geist Mono Variable', 'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: 13,
  /** xterm multiplies the font's cell height; 20px rows at 13px Geist Mono. */
  lineHeight: 1.39,
} as const;
