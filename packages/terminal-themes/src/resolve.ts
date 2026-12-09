// Which look a terminal uses (spec 2772 T1, T3, T10): a pane override first,
// then the pinned look, else the app's light or dark mode picks one.
import type { TerminalAppearance } from "@matrix-os/contracts/terminal-appearance";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { BUILTIN_TERMINAL_THEMES, DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID } from "./builtins.js";

export type AppColorMode = "light" | "dark";

export interface ResolveTerminalThemeInput {
  appearance: Pick<TerminalAppearance, "themeSource" | "lightThemeId" | "darkThemeId" | "pinnedThemeId">;
  mode: AppColorMode;
  /** User, imported and plugin themes; built-ins are always available. */
  themes?: readonly TerminalTheme[];
  /** A per-pane override (T10); an unknown id falls back to the default. */
  overrideId?: string | null;
}

export function terminalThemeCatalog(themes: readonly TerminalTheme[] = []): ReadonlyMap<string, TerminalTheme> {
  const catalog = new Map<string, TerminalTheme>();
  for (const theme of BUILTIN_TERMINAL_THEMES) catalog.set(theme.id, theme);
  // Built-in ids are reserved: another theme never replaces one.
  for (const theme of themes) if (!catalog.has(theme.id)) catalog.set(theme.id, theme);
  return catalog;
}

/** The default look for this appearance and mode, ignoring any pane override. */
export function defaultTerminalThemeId(input: Omit<ResolveTerminalThemeInput, "overrideId" | "themes">): string {
  const { appearance, mode } = input;
  if (appearance.themeSource === "pinned") return appearance.pinnedThemeId;
  return mode === "light" ? appearance.lightThemeId : appearance.darkThemeId;
}

export function resolveTerminalTheme(input: ResolveTerminalThemeInput): TerminalTheme {
  const catalog = terminalThemeCatalog(input.themes);
  const override = input.overrideId ? catalog.get(input.overrideId) : undefined;
  if (override) return override;
  const chosen = catalog.get(defaultTerminalThemeId(input));
  if (chosen) return chosen;
  return catalog.get(input.mode === "light" ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID)!;
}
