import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { resolveTerminalTheme, terminalFontStack, xtermTheme, type XtermThemeOptions } from "@matrix-os/terminal-themes";
import { buildTerminalFontStack } from "../../lib/terminal/terminal-fonts";
import { getTerminalThemePreset } from "../../lib/terminal/terminal-themes";
import type { DesktopAccountTerminalLook } from "../../stores/terminal-appearance";
import type { TerminalThemeId } from "../../lib/terminal/terminal-settings-types";

export type TerminalAppearanceMode = "dark" | "light";

export interface TerminalAppearanceTokens {
  surface: string;
  border: string;
  controlBorder: string;
  control: string;
  selected: string;
  text: string;
  muted: string;
}

const TERMINAL_APPEARANCE_TOKENS: Record<TerminalAppearanceMode, TerminalAppearanceTokens> = {
  dark: {
    surface: "#141614",
    border: "#1f2a24",
    controlBorder: "#2d3a31",
    control: "#1f2a24",
    selected: "#434e3f",
    text: "#e5e7eb",
    muted: "#9ca3af",
  },
  light: {
    surface: "#fffffd",
    border: "#ebeae6",
    controlBorder: "#ebeae6",
    control: "#fafaf6",
    selected: "#fffffd",
    text: "#141413",
    muted: "#6f6f69",
  },
};

export function getTerminalAppearanceTokens(
  mode: TerminalAppearanceMode,
): TerminalAppearanceTokens {
  return TERMINAL_APPEARANCE_TOKENS[mode];
}

export function getDesktopTerminalXtermTheme(
  themeId: TerminalThemeId,
  account?: XtermThemeOptions | null,
  appMode?: TerminalAppearanceMode,
): XtermThemeOptions | ReturnType<typeof getTerminalThemePreset> {
  if (account) return account;
  if (appMode) return xtermTheme(resolveTerminalTheme({ appearance: DEFAULT_TERMINAL_APPEARANCE, mode: appMode }));
  return getTerminalThemePreset(themeId);
}

/** The Electron terminal's own values for everything the account look can set (spec 2772 T5). */
export const DESKTOP_TERMINAL_DEFAULTS = {
  fontFamily: "JetBrains Mono",
  fontSize: 13,
  lineHeight: 1.25,
  scrollback: 5000,
  cursorStyle: "block",
  cursorBlink: true,
  // xterm's own default; Electron never turned it on locally.
  macOptionIsMeta: false,
} as const;

type DesktopTerminalLookTarget = {
  element?: HTMLElement | undefined;
  options: {
    fontFamily?: string; fontSize?: number; lineHeight?: number; scrollback?: number;
    cursorStyle?: "bar" | "block" | "underline"; cursorBlink?: boolean; macOptionIsMeta?: boolean;
  };
};

/**
 * Applies the account font, cursor and behavior, or the desktop values when the
 * account look is absent, so a terminal never keeps a look that went away.
 */
export function applyDesktopTerminalLook(
  terminal: DesktopTerminalLookTarget,
  look: {
    font: DesktopAccountTerminalLook["font"] | null;
    cursor: DesktopAccountTerminalLook["cursor"] | null;
    scrollback: number | null;
    optionAsMeta: boolean | null;
  } | null,
): void {
  const defaults = DESKTOP_TERMINAL_DEFAULTS;
  terminal.options.fontFamily = look?.font ? terminalFontStack(look.font.family) : buildTerminalFontStack(defaults.fontFamily, undefined);
  terminal.options.fontSize = look?.font?.size ?? defaults.fontSize;
  terminal.options.lineHeight = look?.font?.lineHeight ?? defaults.lineHeight;
  if (terminal.element) terminal.element.style.fontVariantLigatures = look?.font ? (look.font.ligatures ? "normal" : "none") : "";
  terminal.options.cursorStyle = look?.cursor?.style ?? defaults.cursorStyle;
  terminal.options.cursorBlink = look?.cursor?.blink ?? defaults.cursorBlink;
  terminal.options.scrollback = look?.scrollback ?? defaults.scrollback;
  terminal.options.macOptionIsMeta = look?.optionAsMeta ?? defaults.macOptionIsMeta;
}
