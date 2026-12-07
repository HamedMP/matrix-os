import { themeSemantics } from "./semantics.js";
import type { ChromeColors } from "./theme-types.js";

/** Semantic variables driven by a theme's chrome layer. */
export function chromeToSemanticVars(chrome: ChromeColors, paletteId = 'matrix'): Record<string, string> {
  const semantic = themeSemantics(chrome, paletteId);
  return {
    "--bg-app": chrome.background,
    "--bg-surface": chrome.card,
    "--bg-raised": chrome.surface3,
    "--bg-overlay": chrome.popover,
    "--bg-sunken": chrome.surface0,
    // Hover and selection are translucent washes of the foreground, so they
    // read the same on the app, sidebar, card and popover layers.
    "--bg-hover": `color-mix(in srgb, ${chrome.foreground} 5%, transparent)`,
    "--bg-active": `color-mix(in srgb, ${chrome.foreground} 8%, transparent)`,
    "--bg-selected": `color-mix(in srgb, ${chrome.foreground} 8%, transparent)`,

    "--sidebar": chrome.sidebar,
    "--sidebar-foreground": chrome.sidebarForeground,
    "--sidebar-accent": chrome.sidebarAccent,
    "--sidebar-accent-foreground": chrome.sidebarAccentForeground,
    "--sidebar-border": `color-mix(in srgb, ${chrome.foreground} 8%, transparent)`,
    "--forest": chrome.sidebar,
    "--forest-deep": chrome.surface0,
    "--forest-foreground": chrome.sidebarForeground,
    "--forest-muted": chrome.mutedForeground,

    // Hairlines: separation comes from faint foreground lines, not grey fills.
    "--border-subtle": `color-mix(in srgb, ${chrome.foreground} 8%, transparent)`,
    "--border-default": `color-mix(in srgb, ${chrome.foreground} 11%, transparent)`,
    "--border-strong": chrome.input,

    "--text-primary": chrome.foreground,
    "--text-secondary": chrome.mutedForeground,
    "--text-tertiary": `color-mix(in srgb, ${chrome.mutedForeground} 82%, ${chrome.background})`,
    "--text-disabled": chrome.mutedForeground,
    "--bg-disabled": chrome.muted,
    "--muted": chrome.muted,
    "--text-on-accent": chrome.primaryForeground,

    "--accent": chrome.primary,
    "--accent-hover": semantic.primaryHover,
    "--text-on-accent-hover": semantic.primaryHoverForeground,
    "--accent-muted": chrome.accent,
    "--accent-text": semantic.accentText,
    "--highlight": chrome.chart4,
    "--highlight-muted": chrome.accent,
    "--success": semantic.success,
    "--success-muted": semantic.successMuted,
    "--success-text": semantic.successText,
    "--text-on-success": semantic.successForeground,
    "--warning": semantic.warning,
    "--warning-muted": semantic.warningMuted,
    "--warning-text": semantic.warningText,
    "--text-on-warning": semantic.warningForeground,
    "--danger": semantic.danger,
    "--danger-muted": semantic.dangerMuted,
    "--danger-text": semantic.dangerText,
    "--text-on-danger": semantic.dangerForeground,
    "--info": semantic.info,
    "--info-muted": semantic.infoMuted,
    "--info-text": semantic.infoText,
    "--text-on-info": semantic.infoForeground,
    "--surface-base-background": chrome.background,
    "--surface-primary": chrome.card,
    "--surface-success": semantic.successMuted,
    "--surface-success-emphasis": semantic.success,
    "--surface-error-emphasis": semantic.danger,
    "--surface-warning-emphasis": semantic.warning,
    "--surface-info-emphasis": semantic.info,
    "--surface-card-foreground-subtle": chrome.card,
    "--surface-tertiary": chrome.secondary,
    "--text-subtle": chrome.mutedForeground,
    "--text-danger": semantic.dangerText,

    "--status-todo": chrome.mutedForeground,
    "--status-running": semantic.infoText,
    "--status-waiting": semantic.warningText,
    "--status-blocked": semantic.dangerText,
    "--status-complete": semantic.successText,
    "--status-attention": semantic.warningText,
    "--status-failed": semantic.dangerText,

    // color-mix keeps the ring translucent for any CSS color form (hex,
    // rgba, oklch); appending a hex alpha only works for 6-digit hex.
    "--focus-ring": `0 0 0 2px color-mix(in srgb, ${chrome.foreground} 30%, transparent)`,
  };
}
