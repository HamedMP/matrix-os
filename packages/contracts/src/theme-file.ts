import { z } from "zod/v4";

/**
 * Themes are data (spec 2773 T1-T6). A theme file in `~/system/themes/*.json`
 * or an app's `contributes.themes` sets a base, a canvas and an accent, and
 * may override individual tokens. Only hex colours reach CSS.
 */
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export const HexColorSchema = z.string().regex(HEX_COLOR);
export const MAX_THEME_FILE_BYTES = 64 * 1024;
export const MAX_THEME_FILES = 200;

const tokenRecord = z.record(z.string().regex(/^[a-zA-Z0-9]{1,32}$/), HexColorSchema)
  .refine((tokens) => Object.keys(tokens).length <= 64);

export const ThemeFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
  name: z.string().min(1).max(64).refine((name) => !/[\p{Cc}\p{Cf}]/u.test(name)),
  base: z.enum(["light", "dark"]),
  canvas: HexColorSchema.optional(),
  accent: HexColorSchema.optional(),
  /** Partial chrome tokens (`background`, `foreground`, `card`, …). */
  tokens: tokenRecord.optional(),
  terminal: tokenRecord.optional(),
  editor: tokenRecord.optional(),
  background: z.strictObject({
    image: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,127}$/).refine((path) => !path.split("/").includes("..")),
    fit: z.enum(["cover", "contain", "tile"]),
  }).optional(),
});
export type ThemeFile = z.infer<typeof ThemeFileSchema>;

/** Theme ids: a built-in id, `file:<slug>` or `app:<appSlug>.<id>`. */
export const THEME_ID_PATTERN = /^(?:[a-z][a-z0-9-]{0,31}|file:[a-z0-9][a-z0-9-]{0,47}|app:[a-z0-9][a-z0-9-]{0,63}\.[a-z0-9][a-z0-9-]{0,47})$/;
export const ThemeIdSchema = z.string().max(120).regex(THEME_ID_PATTERN);
export type ThemeSource = "builtin" | "file" | "app";
export function themeSourceOf(id: string): ThemeSource {
  return id.startsWith("file:") ? "file" : id.startsWith("app:") ? "app" : "builtin";
}

/** WCAG relative luminance contrast ratio of two hex colours. */
export function themeContrastRatio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((offset) => {
      const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

export const MIN_THEME_CONTRAST = 4.5;
/** Required text pairs (spec 2773 T3): [foreground token, background token, layer]. */
export const THEME_CONTRAST_PAIRS = [
  ["foreground", "background", "chrome"],
  ["cardForeground", "card", "chrome"],
  ["popoverForeground", "popover", "chrome"],
  ["primaryForeground", "primary", "chrome"],
  ["sidebarForeground", "sidebar", "chrome"],
  ["mutedForeground", "background", "chrome"],
  ["foreground", "background", "terminal"],
] as const;

type ContrastToken = (typeof THEME_CONTRAST_PAIRS)[number][0 | 1];
export interface ThemeContrastPalette {
  chrome: Partial<Record<ContrastToken, string>>;
  terminal?: Partial<Record<ContrastToken, string>>;
}
export type ThemeContrastResult =
  | { ok: true; checked: number }
  | { ok: false; checked: number; pair: string; ratio: number };

/**
 * Checks every required pair that the palette defines. A palette with zero
 * checked pairs is rejected (no vacuous pass), and so is any pair under 4.5:1.
 */
export function validateThemeContrast(palette: ThemeContrastPalette): ThemeContrastResult {
  let checked = 0;
  for (const [fg, bg, layer] of THEME_CONTRAST_PAIRS) {
    const colors = layer === "chrome" ? palette.chrome : palette.terminal;
    const a = colors?.[fg];
    const b = colors?.[bg];
    if (!a || !b || !HEX_COLOR.test(a) || !HEX_COLOR.test(b)) continue;
    checked += 1;
    const ratio = themeContrastRatio(a, b);
    if (ratio < MIN_THEME_CONTRAST) {
      return { ok: false, checked, pair: `${layer}.${fg}/${bg}`, ratio: Math.floor(ratio * 100) / 100 };
    }
  }
  return checked === 0 ? { ok: false, checked: 0, pair: "none", ratio: 0 } : { ok: true, checked };
}

export const ThemeSummarySchema = z.object({
  id: ThemeIdSchema,
  name: z.string().min(1).max(64),
  source: z.enum(["builtin", "file", "app"]),
  base: z.enum(["light", "dark"]),
  has: z.object({ chrome: z.boolean(), terminal: z.boolean(), editor: z.boolean() }),
  status: z.enum(["ok", "rejected"]),
  rejection: z.object({ reason: z.enum(["contrast", "invalid", "too_large"]), pair: z.string().max(64).optional(), ratio: z.number().optional() }).optional(),
  /** Four swatches for a real preview tile. */
  preview: z.object({ background: HexColorSchema, foreground: HexColorSchema, card: HexColorSchema, accent: HexColorSchema }),
  /** Listed under "More themes" (the older built-ins). */
  more: z.boolean().optional(),
});
export type ThemeSummary = z.infer<typeof ThemeSummarySchema>;

export const ThemeListSchema = z.object({
  items: z.array(ThemeSummarySchema).max(MAX_THEME_FILES + 64),
  /** Files past the 200 cap, listed as "skipped: too many themes". */
  skipped: z.number().int().min(0),
});
export type ThemeList = z.infer<typeof ThemeListSchema>;

export const ThemeActiveSchema = z.object({
  themeId: ThemeIdSchema,
  mode: z.enum(["light", "dark", "system"]),
  accent: HexColorSchema.nullable(),
  revision: z.number().int().min(0),
  /** The applied theme is gone, so Matrix is showing; the UI shows a toast (T6). */
  fellBack: z.boolean(),
  /** The applied file or app theme's data, so any renderer can derive its palette (Electron, mobile). */
  dataTheme: ThemeFileSchema.nullable().optional(),
  /** Set after the applied theme file disappeared and Matrix switched to Matrix (E7); renderers toast it once while fresh. */
  notice: z.object({ kind: z.literal("theme_missing"), themeId: ThemeIdSchema, at: z.string().max(40) }).optional(),
});
export type ThemeActive = z.infer<typeof ThemeActiveSchema>;

/** The green 3g.13 swatch displays the theme default. Selecting it clears the override. */
export const THEME_DEFAULT_ACCENT_SWATCH = "#2f7a4f";
/** Accent swatches of 3g.13 (3050:12976), plus black (Hamed 2026-12-13), then "Custom…". */
export const ACCENT_SWATCHES = [
  THEME_DEFAULT_ACCENT_SWATCH, "#3b6fe0", "#8a4fd8", "#d9573b", "#d99a1e", "#1f9aa8", "#5b5b5b", "#171717",
] as const;

/**
 * The base Matrix palette a data theme starts from: the colours the contrast
 * pairs and previews need. `tests/themes/theme-file.test.ts` keeps these equal
 * to `@matrix-os/brand`'s full derivation, which renderers use.
 */
export const THEME_BASES = {
  light: { foreground: "#242323", mutedForeground: "#635f5f", primary: "#242323", primaryForeground: "#fafafa", background: "#fafafa", card: "#f3f2f2", popover: "#fafafa", sidebar: "#fafafa" },
  dark: { foreground: "#fafafa", mutedForeground: "#c8c6c6", primary: "#fafafa", primaryForeground: "#0d0c0c", background: "#0d0c0c", card: "#242323", popover: "#242323", sidebar: "#061810" },
} as const;

function mixHex(a: string, b: string, amount: number): string {
  return "#" + [1, 3, 5].map((offset) => Math.round(parseInt(a.slice(offset, offset + 2), 16) * (1 - amount)
    + parseInt(b.slice(offset, offset + 2), 16) * amount).toString(16).padStart(2, "0")).join("");
}
const onColor = (background: string) =>
  themeContrastRatio("#ffffff", background) >= themeContrastRatio("#0d0c0c", background) ? "#ffffff" : "#0d0c0c";

/** The chrome and terminal colours of a theme file that its contrast pairs and preview read (spec 2773 T2-T3). */
export function deriveThemeFilePalette(file: Pick<ThemeFile, "base" | "canvas" | "accent" | "tokens" | "terminal">) {
  const base = THEME_BASES[file.base];
  const fg = base.foreground;
  const canvas = file.canvas?.toLowerCase();
  const accent = file.accent?.toLowerCase();
  const chrome: Record<string, string> = {
    background: canvas ?? base.background, foreground: fg,
    card: canvas ? mixHex(canvas, fg, 0.04) : base.card, cardForeground: fg,
    popover: canvas ?? base.popover, popoverForeground: fg,
    sidebar: canvas ? mixHex(canvas, fg, 0.02) : base.sidebar, sidebarForeground: fg,
    mutedForeground: base.mutedForeground,
    primary: accent ?? base.primary, primaryForeground: accent ? onColor(accent) : base.primaryForeground,
  };
  const terminal: Record<string, string> = { foreground: fg, background: canvas ?? base.background };
  for (const [key, value] of Object.entries(file.tokens ?? {})) if (Object.hasOwn(chrome, key)) chrome[key] = value.toLowerCase();
  for (const [key, value] of Object.entries(file.terminal ?? {})) if (Object.hasOwn(terminal, key)) terminal[key] = value.toLowerCase();
  return { chrome, terminal };
}

/** Built-in themes for the catalog (`tests/themes/theme-file.test.ts` keeps them equal to `@matrix-os/brand`). */
export const BUILTIN_THEMES: readonly { id: string; name: string; base: "light" | "dark"; preview: ThemeSummary["preview"]; more?: boolean }[] = Object.freeze([
  { id: "matrix", name: "Matrix", base: "light", preview: { background: "#fafafa", foreground: "#242323", card: "#f3f2f2", accent: "#242323" } },
  { id: "paper", name: "Paper", base: "light", preview: { background: "#f7f3ea", foreground: "#242323", card: "#efebe2", accent: "#7a4e1d" } },
  { id: "midnight", name: "Midnight", base: "dark", preview: { background: "#0d1220", foreground: "#fafafa", card: "#161b29", accent: "#7c94ff" } },
  { id: "forest", name: "Forest", base: "dark", preview: { background: "#0f1d17", foreground: "#fafafa", card: "#182620", accent: "#56c08b" } },
  { id: "sunset", name: "Sunset", base: "light", preview: { background: "#fbf0e8", foreground: "#242323", card: "#f2e8e0", accent: "#b4441f" } },
  { id: "operator", name: "Operator", base: "dark", preview: { background: "#282c34", foreground: "#ffffff", card: "#2c313c", accent: "#ffffff" }, more: true },
  { id: "matrix-neon", name: "Matrix Neon", base: "dark", preview: { background: "#0d0c0c", foreground: "#fafafa", card: "#242323", accent: "#fafafa" }, more: true },
  { id: "true-black", name: "True Black", base: "dark", preview: { background: "#000000", foreground: "#e5e5e5", card: "#0a0a0a", accent: "#e5e5e5" }, more: true },
  { id: "one-dark", name: "One Dark", base: "dark", preview: { background: "#282c34", foreground: "#abb2bf", card: "#2c313c", accent: "#abb2bf" }, more: true },
  { id: "dracula", name: "Dracula", base: "dark", preview: { background: "#282a36", foreground: "#f8f8f2", card: "#2e303e", accent: "#f8f8f2" }, more: true },
  { id: "nord", name: "Nord", base: "dark", preview: { background: "#2e3440", foreground: "#d8dee9", card: "#3b4252", accent: "#d8dee9" }, more: true },
  { id: "gruvbox", name: "Gruvbox", base: "dark", preview: { background: "#282828", foreground: "#ebdbb2", card: "#32302f", accent: "#fabd2f" }, more: true },
  { id: "rose-pine", name: "Rose Pine", base: "dark", preview: { background: "#191724", foreground: "#e0def4", card: "#1f1d2e", accent: "#e0def4" }, more: true },
  { id: "kanagawa", name: "Kanagawa", base: "dark", preview: { background: "#1f1f28", foreground: "#dcd7ba", card: "#252530", accent: "#dcd7ba" }, more: true },
  { id: "vscode", name: "VS Code", base: "dark", preview: { background: "#1F1F1F", foreground: "#CCCCCC", card: "#222222", accent: "#0078D4" }, more: true },
]);
