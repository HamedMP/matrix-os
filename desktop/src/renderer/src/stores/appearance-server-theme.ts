import type { ThemeActive } from '@matrix-os/contracts/theme-file';
import { deriveThemeVariant, getThemeVariant } from '@matrix-os/brand/themes';
import { chromeToSemanticVars } from '@matrix-os/brand/themes/desktop-theme';
import { paintStudioPalette, studioPaletteVars } from '@matrix-os/brand/themes/studio-palette';
import { resolveThemeMode, type PaintedTheme } from '../design/themes/apply';

/**
 * Electron Desktop paints the owner's theme from `system/theme.json` through
 * WS-2's single writer (spec 2773 T4-T6, request ws3-electron-theme-parity):
 * `themes.active` gives the theme, mode, accent and a file theme's data;
 * changes go through `themes.apply` with the revision. Behind `studio_v2_api`.
 * The local appearance state stays a cache.
 */
const NOTICE_FRESH_MS = 10 * 60_000;
const shownNotices = new Set<string>();
export const THEME_MISSING_TOAST = 'Your theme file is gone, so Matrix is showing.';

/** The toast text for a fresh notice not yet shown in this app run, or null. Marks it shown. */
export function takeThemeNotice(active: ThemeActive, now = Date.now()): string | null {
  const at = active.notice?.at;
  if (!at || shownNotices.has(at)) return null;
  const time = Date.parse(at);
  if (!Number.isFinite(time) || now - time > NOTICE_FRESH_MS || time - now > 60_000) return null;
  shownNotices.add(at);
  if (shownNotices.size > 32) shownNotices.delete(shownNotices.values().next().value!);
  return THEME_MISSING_TOAST;
}

/** Paints the active theme: a file theme's data or a built-in, then the accent override. */
export function paintActiveTheme(active: ThemeActive): PaintedTheme {
  const root = document.documentElement;
  const effective = resolveThemeMode(active.mode);
  let paletteId = active.themeId;
  let variant;
  if (active.dataTheme) {
    paletteId = 'matrix';
    // Match Web: the opposite mode keeps the file's accent over Matrix's palette.
    const overrides = active.dataTheme.base === effective
      ? active.dataTheme
      : { accent: active.dataTheme.accent };
    variant = deriveThemeVariant(getThemeVariant('matrix', effective), overrides);
  } else {
    variant = getThemeVariant(active.themeId, effective);
  }
  if (active.accent) variant = deriveThemeVariant(variant, { accent: active.accent });
  root.setAttribute('data-theme', effective);
  root.setAttribute('data-theme-id', paletteId);
  for (const [name, value] of Object.entries(chromeToSemanticVars(variant.chrome, paletteId))) root.style.setProperty(name, value);
  paintStudioPalette(root.style, studioPaletteVars(variant.chrome, effective));
  return { mode: effective, chrome: variant.chrome, paletteId, variant };
}
