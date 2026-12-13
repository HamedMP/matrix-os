import { ACCENT_SWATCHES, HEX_COLOR, THEME_DEFAULT_ACCENT_SWATCH, themeContrastRatio, type ThemeList, type ThemeSummary } from "@matrix-os/contracts/theme-file";

export interface ThemeGallerySections { primary: ThemeSummary[]; more: ThemeSummary[]; files: ThemeSummary[]; rejected: ThemeSummary[] }

/** Group the catalog into Studio built-ins, older built-ins, usable custom themes, and rejected themes. */
export function themeGallerySections(list: ThemeList | null): ThemeGallerySections {
  const items = list?.items ?? [];
  return {
    primary: items.filter((theme) => theme.source === "builtin" && !theme.more),
    more: items.filter((theme) => theme.source === "builtin" && theme.more),
    files: items.filter((theme) => theme.source !== "builtin" && theme.status === "ok"),
    rejected: items.filter((theme) => theme.status === "rejected"),
  };
}

export const ACCENT_NAMES: Readonly<Record<(typeof ACCENT_SWATCHES)[number], string>> = Object.freeze({
  [THEME_DEFAULT_ACCENT_SWATCH]: "theme default",
  "#3b6fe0": "blue", "#8a4fd8": "purple", "#d9573b": "red", "#d99a1e": "amber", "#1f9aa8": "teal", "#5b5b5b": "grey", "#171717": "black",
});

export const ACCENT_MIN_CONTRAST = 3;
/**
 * A custom accent must be hex and stand out from the page: at least 3:1
 * against the background (WCAG non-text contrast). Text on the accent is
 * picked black or white by the palette derivation (spec 2773 T5).
 */
export function checkCustomAccent(value: string, background: string): { ok: true; hex: string } | { ok: false; message: string } {
  const hex = value.trim().startsWith("#") ? value.trim() : `#${value.trim()}`;
  if (!HEX_COLOR.test(hex)) return { ok: false, message: "Use a hex colour like #2563eb" };
  const ratio = themeContrastRatio(hex, background);
  if (ratio < ACCENT_MIN_CONTRAST) return { ok: false, message: `This colour is too faint on the page (${Math.floor(ratio * 100) / 100}:1, needs 3:1)` };
  return { ok: true, hex: hex.toLowerCase() };
}
