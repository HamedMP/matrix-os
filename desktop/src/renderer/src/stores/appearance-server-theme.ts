import { ThemeActiveSchema, type ThemeActive } from '@matrix-os/contracts/theme-file';
import { z } from 'zod/v4';
import { deriveThemeVariant, getThemeVariant } from '@matrix-os/brand/themes';
import { chromeToSemanticVars } from '@matrix-os/brand/themes/desktop-theme';
import type { ApiClient } from '../lib/api';
import { resolveThemeMode, type PaintedTheme } from '../design/themes/apply';

/**
 * Electron Desktop paints the owner's theme from `system/theme.json` through
 * WS-2's single writer (spec 2773 T4-T6, request ws3-electron-theme-parity):
 * `themes.active` gives the theme, mode, accent and a file theme's data;
 * changes go through `themes.apply` with the revision. Behind `studio_v2_api`.
 * The local appearance state stays a cache.
 */
const FLAG_NAMES = ['studio_v2', 'studio_v2_api'] as const;

export function serverThemesEnabled(raw: string | undefined = import.meta.env.VITE_MATRIX_FLAGS): boolean {
  if (!raw || raw.length > 4096) return false;
  const items = raw.split(',').map((item) => item.trim());
  const off = (name: string) => items.includes(`-${name}`);
  const on = (name: string) => !off(name) && (items.includes(name) || items.includes('all'));
  return FLAG_NAMES.every(on);
}

export class ThemeRevisionConflict extends Error {
  constructor() { super('revision_conflict'); this.name = 'ThemeRevisionConflict'; }
}

export async function readActiveTheme(api: Pick<ApiClient, 'post'>): Promise<ThemeActive> {
  const raw = await api.post('/api/v1/themes.active', {}, { timeoutMs: 10_000 });
  rememberThemeNotice(raw);
  return ThemeActiveSchema.parse(raw);
}

/**
 * The fallback notice WS-2 writes when the applied file or app theme is
 * deleted (1ce0067f3c): toast once while it is under 10 minutes old, as Web
 * does. Read from the themes.active answer when it carries `notice`.
 */
const NoticeSchema = z.object({ notice: z.object({ kind: z.literal('theme_missing'), at: z.string().max(40) }) });
const NOTICE_FRESH_MS = 10 * 60_000;
const shownNotices = new Set<string>();
let pendingNotice: string | null = null;

function rememberThemeNotice(raw: unknown): void {
  const parsed = NoticeSchema.safeParse(raw);
  if (parsed.success) pendingNotice = parsed.data.notice.at;
}

export const THEME_MISSING_TOAST = 'Your theme file is gone, so Matrix is showing.';

/** The toast text for a fresh notice not yet shown in this app run, or null. Marks it shown. */
export function takeThemeNotice(now = Date.now()): string | null {
  const at = pendingNotice;
  pendingNotice = null;
  if (!at || shownNotices.has(at)) return null;
  const time = Date.parse(at);
  if (!Number.isFinite(time) || now - time > NOTICE_FRESH_MS || time - now > 60_000) return null;
  shownNotices.add(at);
  if (shownNotices.size > 32) shownNotices.delete(shownNotices.values().next().value!);
  return THEME_MISSING_TOAST;
}

export async function applyActiveTheme(
  api: Pick<ApiClient, 'post'>,
  input: { baseRevision: number; themeId?: string; mode?: 'light' | 'dark' | 'system'; accent?: string | null },
): Promise<ThemeActive> {
  try {
    return ThemeActiveSchema.parse(await api.post('/api/v1/themes.apply', input, { timeoutMs: 10_000 }));
  } catch (error: unknown) {
    if ((error as { httpStatus?: number }).httpStatus === 409) throw new ThemeRevisionConflict();
    throw error;
  }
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
  return { mode: effective, chrome: variant.chrome, paletteId };
}
