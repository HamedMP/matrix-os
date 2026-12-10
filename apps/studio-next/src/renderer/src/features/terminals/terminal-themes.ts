/**
 * The shared terminal theme model (`packages/terminal-themes`: built-in looks, resolution, xterm
 * options), read from its source. studio-next does not declare the package yet because the
 * lockfile update waits on the shared install slot; declare `@matrix-os/terminal-themes` and import
 * it by name once it is installed. Only this file reaches across the package boundary.
 */
export {
  BUILTIN_TERMINAL_THEMES, DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID,
  defaultTerminalThemeId, resolveTerminalTheme, terminalThemeCatalog, xtermTheme,
} from "../../../../../../../packages/terminal-themes/src/index";
