import { chromeToSemanticVars } from "@matrix-os/brand/themes/desktop-theme";
export { chromeToSemanticVars } from "@matrix-os/brand/themes/desktop-theme";
import { paintStudioPalette, studioPaletteVars } from "@matrix-os/brand/themes/studio-palette";
import type { ChromeColors, CustomTheme, UnifiedThemeVariant } from "./index";
import { getThemeChrome, getThemeVariant, getUnifiedTheme } from "./index";

// tokens.css supplies the first paint. Every selected theme uses this same
// mapping so previews and the running interface remain consistent.

export type ThemeMode = "dark" | "light" | "system";
export type ResolvedThemeMode = Exclude<ThemeMode, "system">;
/** `variant` is the full painted theme (chrome + editor), so editors use what the window paints. */
export type PaintedTheme = { mode: ResolvedThemeMode; chrome: ChromeColors; paletteId: string; variant: UnifiedThemeVariant };

export function resolveThemeMode(mode: ThemeMode): ResolvedThemeMode {
  if (mode !== "system") return mode;
  return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
}

/**
 * Applies a unified theme to the document: sets data-theme for the stylesheet
 * variant and overrides the semantic variables with
 * the theme's chrome layer.
 */
export function applyUnifiedTheme(themeId: string, mode: ThemeMode, custom?: CustomTheme | null): PaintedTheme {
  const root = document.documentElement;
  const theme = getUnifiedTheme(themeId);
  const requested = resolveThemeMode(mode);
  // A single-variant theme renders its own variant regardless of mode, and
  // data-theme must match so stylesheet fallbacks stay coherent.
  const effective = (requested === "dark" ? theme.dark : theme.light)
    ? requested
    : theme.dark
      ? "dark"
      : "light";
  root.setAttribute("data-theme", effective);
  const paletteId = themeId === "custom" && custom ? "custom" : theme.id;
  root.setAttribute("data-theme-id", paletteId);
  const chrome = getThemeChrome(themeId, effective, custom);
  const vars = chromeToSemanticVars(chrome, paletteId);
  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }
  paintStudioPalette(root.style, studioPaletteVars(chrome, effective));
  return { mode: effective, chrome, paletteId, variant: getThemeVariant(themeId, effective, custom) };
}
