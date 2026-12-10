import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { listUniqueAppManifests } from "../app-runtime/app-index.js";
import {
  BUILTIN_THEMES, MAX_THEME_FILE_BYTES, MAX_THEME_FILES, ThemeFileSchema, ThemeListSchema, validateThemeContrast,
  type ThemeFile, type ThemeList, type ThemeSummary,
} from "@matrix-os/contracts/theme-file";
import { deriveEffectiveThemeVariant } from "@matrix-os/brand/themes/web-theme";

const FILE_SLUG = /^([a-z0-9][a-z0-9-]{0,47})\.json$/;

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

export type ThemeFileRead =
  | { ok: true; file: ThemeFile }
  | { ok: false; reason: "invalid" | "too_large" | "missing" };

/**
 * Reads one `~/system/themes/<slug>.json`. Symlinks and anything but a
 * regular file are treated as missing, so nothing outside the folder is read.
 */
export async function readThemeFile(homePath: string, slug: string): Promise<ThemeFileRead> {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) return { ok: false, reason: "missing" };
  const path = join(homePath, "system", "themes", `${slug}.json`);
  try {
    const info = await lstat(path);
    if (!info.isFile()) return { ok: false, reason: "missing" };
    if (info.size > MAX_THEME_FILE_BYTES) return { ok: false, reason: "too_large" };
    const text = await readFile(path, "utf8");
    if (Buffer.byteLength(text) > MAX_THEME_FILE_BYTES) return { ok: false, reason: "too_large" };
    let raw: unknown;
    try { raw = JSON.parse(text); }
    catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return { ok: false, reason: "invalid" };
    }
    const parsed = ThemeFileSchema.safeParse(raw);
    return parsed.success ? { ok: true, file: parsed.data } : { ok: false, reason: "invalid" };
  } catch (error: unknown) {
    if (isMissing(error)) return { ok: false, reason: "missing" };
    throw error;
  }
}

export const MAX_APP_THEMES = 16;
/** ThemeListSchema's bound: built-ins, files and app themes together. */
const MAX_LISTED_THEMES = MAX_THEME_FILES + 64;

/** Themes an installed app adds in `contributes.themes` (spec 2773 T4), keyed `app:<appSlug>.<id>`. */
export async function readAppThemes(homePath: string): Promise<{ id: string; read: ThemeFileRead }[]> {
  const out: { id: string; read: ThemeFileRead }[] = [];
  for (const app of (await listUniqueAppManifests(join(homePath, "apps"))).slice(0, 200)) {
    const raw = (app.manifest as { contributes?: unknown }).contributes;
    const themes = raw && typeof raw === "object" ? (raw as { themes?: unknown }).themes : undefined;
    if (!Array.isArray(themes)) continue;
    for (const entry of themes.slice(0, MAX_APP_THEMES)) {
      const parsed = ThemeFileSchema.safeParse(entry);
      const id = parsed.success ? parsed.data.id : (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string" ? String((entry as { id: string }).id).slice(0, 48) : null);
      if (!id || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || app.slug.length > 64) continue;
      out.push({ id: `app:${app.slug}.${id}`, read: parsed.success ? { ok: true, file: parsed.data } : { ok: false, reason: "invalid" } });
    }
  }
  return out;
}

export async function readAppTheme(homePath: string, themeId: string): Promise<ThemeFileRead> {
  const found = (await readAppThemes(homePath)).find((theme) => theme.id === themeId);
  return found ? found.read : { ok: false, reason: "missing" };
}

/** A file theme's catalog row: rejected with its failing pair and ratio when contrast fails (spec 2773 T3). */
export function summarizeThemeFile(slug: string, read: ThemeFileRead, idOverride?: string): ThemeSummary | null {
  const id = idOverride ?? `file:${slug}`;
  const source = id.startsWith("app:") ? "app" as const : "file" as const;
  if (!read.ok) {
    if (read.reason === "missing") return null;
    return {
      id, name: slug, source, base: "light", has: { chrome: false, terminal: false, editor: false }, status: "rejected",
      rejection: { reason: read.reason }, preview: { background: "#ffffff", foreground: "#000000", card: "#ffffff", accent: "#000000" },
    };
  }
  const palette = deriveEffectiveThemeVariant({ themeId: id, customTheme: null }, read.file.base, read.file);
  const contrast = validateThemeContrast(palette);
  const preview = { background: palette.chrome.background, foreground: palette.chrome.foreground, card: palette.chrome.card, accent: palette.chrome.primary };
  return {
    id, name: read.file.name, source, base: read.file.base,
    has: { chrome: true, terminal: read.file.terminal !== undefined, editor: read.file.editor !== undefined },
    status: contrast.ok ? "ok" : "rejected",
    ...(contrast.ok ? {} : { rejection: { reason: "contrast" as const, pair: contrast.pair, ratio: contrast.ratio } }),
    preview,
  };
}

/** `themes.list`: built-ins, then up to 200 file themes; more are counted as skipped (spec 2773 T4). */
export async function listThemes(homePath: string, options: { has?: "chrome" | "terminal" | "editor" } = {}): Promise<ThemeList> {
  const items: ThemeSummary[] = BUILTIN_THEMES.map((theme) => ({
    id: theme.id, name: theme.name, source: "builtin", base: theme.base,
    has: { chrome: true, terminal: true, editor: true }, status: "ok", preview: theme.preview, ...(theme.more ? { more: true } : {}),
  }));
  let names: string[] = [];
  try { names = (await readdir(join(homePath, "system", "themes"))).filter((name) => FILE_SLUG.test(name)).sort(); }
  catch (error: unknown) {
    if (!isMissing(error)) throw error;
  }
  let skipped = Math.max(0, names.length - MAX_THEME_FILES);
  for (const name of names.slice(0, MAX_THEME_FILES)) {
    const slug = FILE_SLUG.exec(name)![1]!;
    const summary = summarizeThemeFile(slug, await readThemeFile(homePath, slug));
    if (summary) items.push(summary);
  }
  // App themes share the list's cap; the rest are counted as skipped, and a repeated id is listed once.
  const seen = new Set(items.map((item) => item.id));
  for (const theme of await readAppThemes(homePath)) {
    if (seen.has(theme.id)) continue;
    if (items.length >= MAX_LISTED_THEMES) { skipped += 1; continue; }
    const summary = summarizeThemeFile(theme.id.slice(theme.id.indexOf(".") + 1), theme.read, theme.id);
    if (summary) { items.push(summary); seen.add(theme.id); }
  }
  const filtered = options.has ? items.filter((item) => item.has[options.has!]) : items;
  return ThemeListSchema.parse({ items: filtered, skipped });
}
