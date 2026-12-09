import { getThemeVariables, type ThemeVars } from "../../lib/os-bridge";

/** WS-2's bridge marker (D41/D47): the app document follows Studio, or explicit null to leave it. */
export type AppViewerStudioTheme = { theme: "light" | "dark" } | null;

/** Root attributes whose change alters the app palette; the AppViewer observer watches all of them. */
export const APP_VIEWER_THEME_ATTRIBUTES = [
  "style",
  "class",
  "data-theme-style",
  "data-theme",
  "data-studio-active",
  "data-studio-theme",
] as const;

/**
 * While Studio is active, these app properties take Studio tokens (WS-3, D41); the names are the
 * ones Office and other apps already read (D47). Unset Studio tokens keep the Appearance value.
 */
const STUDIO_APP_THEME_MAP: Readonly<Record<string, string>> = {
  "--matrix-bg": "--studio-surface-base",
  "--matrix-fg": "--studio-text-primary",
  "--matrix-card": "--studio-surface-raised",
  "--matrix-card-bg": "--studio-surface-raised",
  "--matrix-card-fg": "--studio-text-primary",
  "--matrix-popover": "--studio-surface-raised",
  "--matrix-popover-fg": "--studio-text-primary",
  "--matrix-border": "--studio-border-default",
  "--matrix-muted": "--studio-surface-sunken",
  "--matrix-muted-fg": "--studio-text-muted",
  "--matrix-primary": "--studio-action-primary",
  "--matrix-primary-fg": "--studio-action-primary-fg",
  "--matrix-accent": "--studio-brand-accent",
};

function studioPresentation(root: HTMLElement, style: CSSStyleDeclaration): AppViewerStudioTheme {
  if (!root.hasAttribute("data-studio-active")) return null;
  for (const mode of [root.getAttribute("data-studio-theme"), root.getAttribute("data-theme"), style.colorScheme]) {
    if (mode === "light" || mode === "dark") return { theme: mode };
  }
  return { theme: "light" };
}

/** The palette and Studio marker the Web app viewer sends to an app document. */
export function readAppViewerTheme(root: HTMLElement): { vars: ThemeVars; studio: AppViewerStudioTheme } {
  const style = getComputedStyle(root);
  const vars = getThemeVariables(style);
  const studio = studioPresentation(root, style);
  if (!studio) return { vars, studio };
  for (const [appVar, studioVar] of Object.entries(STUDIO_APP_THEME_MAP)) {
    const value = style.getPropertyValue(studioVar).trim();
    if (value) vars[appVar] = value;
  }
  vars["--matrix-color-scheme"] = studio.theme;
  return { vars, studio };
}
