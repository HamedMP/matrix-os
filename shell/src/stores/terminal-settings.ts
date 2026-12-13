import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  DEFAULT_TERMINAL_APP_THEME_ID,
  DEFAULT_TERMINAL_FONT_SIZE,
  DEFAULT_TERMINAL_THEME_ID,
  isShellThemeId,
  type ShellThemeId,
  type TerminalAppThemeId,
  type TerminalThemeId,
} from "./terminal-defaults";

export {
  DEFAULT_TERMINAL_APP_THEME_ID,
  DEFAULT_TERMINAL_FONT_SIZE,
  DEFAULT_TERMINAL_THEME_ID,
  isShellThemeId,
  type ShellThemeId,
  type TerminalAppThemeId,
  type TerminalThemeId,
} from "./terminal-defaults";

export const TERMINAL_FONT_FAMILIES = ["MesloLGS NF", "Berkeley Mono", "JetBrains Mono", "Fira Code"] as const;
export type TerminalFontFamily = (typeof TERMINAL_FONT_FAMILIES)[number];
export type TerminalCursorStyle = "block" | "bar" | "underline";
export type TerminalBellMode = "off" | "visual" | "sound";

/**
 * The account's terminal look (spec 2772 B1/B2), resolved for this client.
 * Set only while studio_v2_terminals is on; never persisted here (the server
 * document is the source of truth), so turning the flag off restores the
 * local settings untouched.
 */
export interface AccountTerminalLook {
  themeId: string;
  xtermTheme: {
    background: string; foreground: string; cursor: string; selectionBackground: string;
    black: string; red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; white: string;
    brightBlack: string; brightRed: string; brightGreen: string; brightYellow: string;
    brightBlue: string; brightMagenta: string; brightCyan: string; brightWhite: string;
  };
  fontFamily: string;
  fontSize: number;
  ligatures: boolean;
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
  lineHeight?: number;
  scrollback?: number;
  optionAsMeta?: boolean;
  padding?: number;
  bell?: TerminalBellMode;
}

interface TerminalSettings {
  account: AccountTerminalLook | null;
  setAccount: (account: AccountTerminalLook | null) => void;
  appThemeId: TerminalAppThemeId;
  themeId: TerminalThemeId;
  fontSize: number;
  fontFamily: TerminalFontFamily;
  ligatures: boolean;
  cursorStyle: TerminalCursorStyle;
  smoothScroll: boolean;
  cursorBlink: boolean;
  setAppThemeId: (appThemeId: TerminalAppThemeId) => void;
  setThemeId: (themeId: TerminalThemeId) => void;
  setFontSize: (fontSize: number) => void;
  setFontFamily: (fontFamily: TerminalFontFamily) => void;
  setLigatures: (ligatures: boolean) => void;
  setCursorStyle: (cursorStyle: TerminalCursorStyle) => void;
  setSmoothScroll: (smoothScroll: boolean) => void;
  setCursorBlink: (cursorBlink: boolean) => void;
}

export const useTerminalSettings = create<TerminalSettings>()(
  persist(
    (set) => ({
      account: null,
      setAccount: (account) => set({ account }),
      appThemeId: DEFAULT_TERMINAL_APP_THEME_ID,
      themeId: DEFAULT_TERMINAL_THEME_ID,
      fontSize: DEFAULT_TERMINAL_FONT_SIZE,
      fontFamily: "MesloLGS NF",
      ligatures: true,
      cursorStyle: "block",
      smoothScroll: false,
      cursorBlink: true,
      setAppThemeId: (appThemeId) => set({ appThemeId }),
      setThemeId: (themeId) => set({ themeId }),
      setFontSize: (fontSize) => set({ fontSize }),
      setFontFamily: (fontFamily) => set({ fontFamily }),
      setLigatures: (ligatures) => set({ ligatures }),
      setCursorStyle: (cursorStyle) => set({ cursorStyle }),
      setSmoothScroll: (smoothScroll) => set({ smoothScroll }),
      setCursorBlink: (cursorBlink) => set({ cursorBlink }),
    }),
    {
      name: "matrix-os-terminal-settings",
      // The account look comes from the server each session; only local settings persist.
      partialize: ({ account: _account, setAccount: _setAccount, ...local }) => local,
    },
  ),
);
