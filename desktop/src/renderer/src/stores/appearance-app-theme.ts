import { themeSemantics } from "@matrix-os/brand/themes";
import type { PaintedTheme, ResolvedThemeMode } from "../design/themes/apply";

export interface AppliedAppearanceTheme {
  mode: ResolvedThemeMode;
  variables: Record<string, string>;
}

/** Projects the palette already painted by Appearance into the hosted app theme protocol. */
export function hostedAppTheme({ mode, chrome, paletteId }: PaintedTheme, font: string, monoFont: string): AppliedAppearanceTheme {
  const { danger, success, warning } = themeSemantics(chrome, paletteId);
  return {
    mode,
    variables: {
      "--matrix-color-scheme": mode,
      "--matrix-bg": chrome.background,
      "--matrix-fg": chrome.foreground,
      "--matrix-card": chrome.card,
      "--matrix-card-bg": chrome.card,
      "--matrix-card-fg": chrome.cardForeground,
      "--matrix-popover": chrome.popover,
      "--matrix-popover-fg": chrome.popoverForeground,
      "--matrix-secondary": chrome.secondary,
      "--matrix-secondary-fg": chrome.secondaryForeground,
      "--matrix-muted": chrome.muted,
      "--matrix-muted-fg": chrome.mutedForeground,
      "--matrix-primary": chrome.primary,
      "--matrix-primary-fg": chrome.primaryForeground,
      "--matrix-brand-primary": chrome.sidebar,
      "--matrix-brand-deep": chrome.surface0,
      "--matrix-accent": chrome.primary,
      "--matrix-accent-fg": chrome.primaryForeground,
      "--matrix-destructive": danger,
      "--matrix-success": success,
      "--matrix-warning": warning,
      "--matrix-border": chrome.border,
      "--matrix-input": chrome.input,
      "--matrix-input-bg": chrome.input,
      "--matrix-ring": chrome.ring,
      "--matrix-font-sans": font,
      "--matrix-font-mono": monoFont,
      "--matrix-radius": "0.5rem",
    },
  };
}
