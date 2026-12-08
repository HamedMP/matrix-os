// What selecting a gallery card changes (spec 2772 T1): following the app, a
// look replaces the light or dark look of its own base; pinned, it is the pin.
import type { TerminalAppearance, TerminalAppearancePatch } from "@matrix-os/contracts/terminal-appearance";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";

export function selectThemePatch(appearance: TerminalAppearance, theme: TerminalTheme): TerminalAppearancePatch {
  if (appearance.themeSource === "pinned") return { pinnedThemeId: theme.id };
  return theme.base === "light" ? { lightThemeId: theme.id } : { darkThemeId: theme.id };
}
