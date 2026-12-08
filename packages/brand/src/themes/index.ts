import { customizeVariant, polishVariant, type CustomTheme } from "./customization.js";
import { lightCompanion } from "./light-variants.js";
import type {
  ChromeColors,
  EditorThemeColors,
  TerminalThemeColors,
  UnifiedThemeDefinition,
  UnifiedThemeVariant,
} from "./theme-types.js";
import { matrix } from "./matrix.js";
import { matrixNeon } from "./matrix-neon.js";
import { operator } from "./operator.js";
import { trueBlack } from "./true-black.js";
import { oneDark } from "./one-dark.js";
import { dracula } from "./dracula.js";
import { nord } from "./nord.js";
import { gruvbox } from "./gruvbox.js";
import { rosePine } from "./rose-pine.js";
import { kanagawa } from "./kanagawa.js";
import { vscode } from "./vscode.js";
import { forest, midnight, paper, sunset } from "./studio-themes.js";

export type {
  ChromeColors,
  EditorThemeColors,
  TerminalThemeColors,
  UnifiedThemeDefinition,
  UnifiedThemeVariant,
} from "./theme-types.js";

export const DEFAULT_THEME_ID = "matrix";
export const RETIRED_THEME_IDS = ["tokyo-night", "solarized", "catppuccin"] as const;
export { themeSemantics } from "./semantics.js";
export { deriveThemeVariant, type ThemeDerivationInput } from "./derive.js";
/** The Studio v2 built-ins listed first in Appearance; the rest show under "More themes". */
export const STUDIO_THEME_IDS = ["matrix", "paper", "midnight", "forest", "sunset"] as const;
export { FONT_OPTIONS, MONO_FONT_OPTIONS, COLOR_FIELDS, normalizeCustomTheme, contrastRatio } from "./customization.js";
export type { CustomTheme, CustomColors, FontId, MonoFontId } from "./customization.js";

export const unifiedThemes: UnifiedThemeDefinition[] = [
  matrix,
  paper,
  midnight,
  forest,
  sunset,
  operator,
  matrixNeon,
  trueBlack,
  oneDark,
  dracula,
  nord,
  gruvbox,
  rosePine,
  kanagawa,
  vscode,
].map((theme) => {
  const companions: Record<string, [string, string]> = {
    "one-dark": ["#fafafa", "#383a42"],
    dracula: ["#f8f6fc", "#383347"], nord: ["#eceff4", "#2e3440"],
    gruvbox: ["#fbf1c7", "#3c3836"], kanagawa: ["#f2ecdf", "#43436c"],
  };
  const companion = companions[theme.id];
  return { ...theme, dark: theme.dark && polishVariant(theme.dark),
    light: theme.light ? polishVariant(theme.light) : lightCompanion(theme.dark!, ...companion!),
  };
});

const themeMap = new Map(unifiedThemes.map((theme) => [theme.id, theme]));

export function isThemeId(value: unknown): value is string {
  return typeof value === "string" && (value === "custom" || themeMap.has(value));
}

/** `file:<slug>` and `app:<appSlug>.<id>` themes (spec 2773 T4, T6). Their palettes come from the theme catalog. */
export const DATA_THEME_ID = /^(?:file:[a-z0-9][a-z0-9-]{0,47}|app:[a-z0-9][a-z0-9-]{0,63}\.[a-z0-9][a-z0-9-]{0,47})$/;
export function isDataThemeId(value: unknown): value is string {
  return typeof value === "string" && DATA_THEME_ID.test(value);
}

export function getUnifiedTheme(id: string): UnifiedThemeDefinition {
  return themeMap.get(id) ?? themeMap.get(DEFAULT_THEME_ID)!;
}

/**
 * Resolves the variant for a theme, falling back across the theme's own
 * variants (a dark-only theme renders dark even in light mode) and finally to
 * the default theme, which carries both variants.
 */
export function getThemeVariant(id: string, mode: "dark" | "light", custom?: CustomTheme | null): UnifiedThemeVariant {
  if (id === "custom" && custom) return customizeVariant(getThemeVariant(custom.baseThemeId === "custom" ? DEFAULT_THEME_ID : custom.baseThemeId, mode), custom[mode]);
  const theme = getUnifiedTheme(id);
  const fallback = getUnifiedTheme(DEFAULT_THEME_ID);
  return (mode === "dark" ? theme.dark : theme.light)
    ?? theme.dark
    ?? theme.light
    ?? (mode === "dark" ? fallback.dark : fallback.light)
    ?? fallback.dark!;
}

export function getThemeChrome(id: string, mode: "dark" | "light", custom?: CustomTheme | null): ChromeColors {
  return getThemeVariant(id, mode, custom).chrome;
}

export function getThemeTerminalColors(id: string, mode: "dark" | "light", custom?: CustomTheme | null): TerminalThemeColors {
  return getThemeVariant(id, mode, custom).terminal;
}

export function getThemeEditorColors(id: string, mode: "dark" | "light", custom?: CustomTheme | null): EditorThemeColors {
  return getThemeVariant(id, mode, custom).editor;
}
