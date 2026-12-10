"use client";

import { toast } from "sonner";
import { legacyThemeMode } from "@matrix-os/brand/themes/customization";
import { isDataThemeId, RETIRED_THEME_IDS } from "@matrix-os/brand/themes";
import { ThemeFileSchema, type ThemeFile } from "@matrix-os/contracts/theme-file";
import { buildWebTheme, deriveEffectiveThemeVariant } from "@matrix-os/brand/themes/web-theme";
import { paintStudioFonts, paintStudioPalette, studioFontVars, studioPaletteVars } from "@matrix-os/brand/themes/studio-palette";
import { normalizeAppearance, type AppearancePreferences } from "@matrix-os/brand/themes/preferences";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useFileWatcher } from "./useFileWatcher";
import { getGatewayUrl } from "@/lib/gateway";
import {
  loadShellSnapshot,
  saveShellSnapshot,
  type ShellSnapshotScope,
} from "@/lib/shell-snapshot-cache";

export interface Theme {
  name: string;
  revision?: number;
  appearance?: AppearancePreferences;
  mode?: "light" | "dark";
  style?: "flat" | "neumorphic" | "macos-glass" | "winxp" | "win11";
  colors: Record<string, string>;
  fonts: Record<string, string>;
  radius: string;
  /** The applied `file:`/`app:` theme's data, written by `themes.apply` (spec 2773 T4). */
  dataTheme?: ThemeFile;
  /** Written by the gateway when the applied theme file disappeared and Matrix fell back (spec 2773 E7). */
  notice?: { kind: "theme_missing"; at: string };
}

/** A fallback notice is news for 10 minutes; older ones are history, not a toast. */
const THEME_NOTICE_FRESH_MS = 10 * 60 * 1000;
const shownThemeNotices = new Set<string>();

/** The toast text for a fresh, not yet shown fallback notice, or null. Marks it shown. */
export function takeThemeNotice(theme: Theme, now: number = Date.now()): string | null {
  const notice = theme.notice;
  if (!notice || shownThemeNotices.has(notice.at)) return null;
  const at = Date.parse(notice.at);
  if (!Number.isFinite(at) || now - at > THEME_NOTICE_FRESH_MS || at - now > 60_000) return null;
  if (shownThemeNotices.size >= 32) shownThemeNotices.clear();
  shownThemeNotices.add(notice.at);
  return "Your theme file is gone, so Matrix is showing.";
}

export const DEFAULT_THEME: Theme = buildWebTheme();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringEntries(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function themeRevision(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function normalizeTheme(value: unknown, fallbackTheme: Theme = DEFAULT_THEME): Theme {
  if (!isRecord(value)) return fallbackTheme;
  if (Object.keys(value).length === 0) return fallbackTheme;

  if (typeof value.name === 'string' && (RETIRED_THEME_IDS as readonly string[]).includes(value.name) && !value.appearance) {
    const mode = value.mode === 'light' || value.mode === 'dark' ? value.mode : legacyThemeMode(String(stringEntries(value.colors).background ?? '#ffffff'));
    return { ...buildWebTheme({ ...normalizeAppearance({}), mode }), revision: themeRevision(value.revision) };
  }
  const colors = { ...fallbackTheme.colors, ...stringEntries(value.colors) };
  const savedColors = stringEntries(value.colors);
  // Older files used general chrome tokens for navigation.
  for (const [key, fallback] of Object.entries({ sidebar: 'secondary', 'sidebar-foreground': 'foreground', 'sidebar-primary': 'primary', 'sidebar-primary-foreground': 'primary-foreground', 'sidebar-accent': 'accent', 'sidebar-accent-foreground': 'accent-foreground', 'sidebar-border': 'border', 'sidebar-ring': 'ring' })) {
    if (!savedColors[key]) colors[key] = colors[fallback]!;
  }
  return {
    revision: themeRevision(value.revision),
    ...(isRecord(value.appearance) ? { appearance: normalizeAppearance(value.appearance) } : {}),
    ...(() => { const parsed = ThemeFileSchema.safeParse(value.dataTheme); return parsed.success ? { dataTheme: parsed.data } : {}; })(),
    ...(isRecord(value.notice) && value.notice.kind === "theme_missing" && typeof value.notice.at === "string" && value.notice.at.length <= 40
      ? { notice: { kind: "theme_missing" as const, at: value.notice.at } } : {}),
    name: typeof value.name === "string" && value.name.trim() ? value.name : fallbackTheme.name,
    ...(value.mode === "light" || value.mode === "dark" ? { mode: value.mode } : {}),
    ...(value.style === "flat" ||
      value.style === "neumorphic" ||
      value.style === "macos-glass" ||
      value.style === "winxp" ||
      value.style === "win11"
      ? { style: value.style }
      : fallbackTheme.style
        ? { style: fallbackTheme.style }
        : {}),
    colors,
    fonts: {
      ...fallbackTheme.fonts,
      ...stringEntries(value.fonts),
    },
    radius: typeof value.radius === "string" && value.radius.trim() ? value.radius : fallbackTheme.radius,
  };
}

function resolveTheme(saved: Theme, systemDark: boolean): Theme {
  const derived = saved.appearance ? buildWebTheme(saved.appearance, systemDark, saved.dataTheme) : null;
  return derived ? { ...saved, ...derived, name: saved.name, colors: { ...saved.colors, ...derived.colors }, fonts: { ...saved.fonts, ...derived.fonts } } : saved;
}

function applyTheme(saved: Theme) {
  const theme = resolveTheme(saved, window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false);
  const root = document.documentElement;

  // Set mode attribute so CSS and apps can detect light/dark
  const mode = theme.mode ?? inferMode(theme);
  root.setAttribute("data-theme", mode);
  root.style.colorScheme = mode;
  if (mode === "dark") {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }

  for (const [key, value] of Object.entries(theme.colors)) {
    root.style.setProperty(`--${key}`, value);
  }

  for (const [key, value] of Object.entries(theme.fonts)) {
    root.style.setProperty(`--font-${key}`, value);
  }

  root.style.setProperty("--radius", theme.radius);

  // Set theme style attribute for CSS design-system overrides
  root.setAttribute("data-theme-style", theme.style ?? "flat");

  // The chosen palette reaches Studio too, marked like Electron (a file theme paints over Matrix).
  const appearance = saved.appearance;
  if (appearance) root.setAttribute("data-theme-id", isDataThemeId(appearance.themeId) ? "matrix" : appearance.themeId);
  else root.removeAttribute("data-theme-id");
  const chrome = appearance ? deriveEffectiveThemeVariant(appearance, mode, saved.dataTheme).chrome : null;
  paintStudioPalette(root.style, chrome ? studioPaletteVars(chrome, mode) : {});
  paintStudioFonts(root.style, appearance ? studioFontVars(appearance.fontId, appearance.monoFontId) : {});
}

/** Infer light/dark mode from the background color luminance */
function inferMode(theme: Theme): "light" | "dark" {
  return legacyThemeMode(theme.colors.background ?? '#ffffff');
}

export function getThemeFallback(): Theme {
  // First-run shell fallback stays light. Terminal readability is handled by
  // terminal-specific settings, not by changing global shell theme tokens.
  return DEFAULT_THEME;
}

export interface ShellCacheHookOptions {
  cacheScope?: ShellSnapshotScope | null;
}

interface ThemeRuntimeCache {
  gatewayUrl: string;
  theme: Theme;
}

let themeRuntimeCache: ThemeRuntimeCache | null = null;

function rememberTheme(gatewayUrl: string, theme: Theme): void {
  themeRuntimeCache = { gatewayUrl, theme };
}

function initialTheme(
  cacheScope: ShellSnapshotScope | null,
  fallbackTheme: Theme,
  gatewayUrl: string,
): Theme {
  // A scoped root never borrows another user's/runtime's module snapshot.
  // Nested consumers without a scope may reuse only the current gateway's
  // already-applied value, avoiding a transient reset to the default design.
  if (cacheScope) {
    return normalizeTheme(loadShellSnapshot(cacheScope)?.theme, fallbackTheme);
  }
  return themeRuntimeCache?.gatewayUrl === gatewayUrl
    ? themeRuntimeCache.theme
    : fallbackTheme;
}

// One bounded admission slot covers every whole-theme writer in this renderer.
let themeWriteInFlight: { gatewayUrl: string } | null = null;
const THEME_WRITE_EVENT = "matrix-theme-write-pending";
function subscribeThemeWrites(onChange: () => void) {
  window.addEventListener(THEME_WRITE_EVENT, onChange);
  return () => window.removeEventListener(THEME_WRITE_EVENT, onChange);
}
function themeWritePending() { return themeWriteInFlight !== null; }
function notifyThemeWrites() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(THEME_WRITE_EVENT));
}

export function useThemeState(options: ShellCacheHookOptions = {}) {
  const writePending = useSyncExternalStore(subscribeThemeWrites, themeWritePending, () => false);
  const fallbackTheme = getThemeFallback();
  const cacheScope = options.cacheScope ?? null;
  const cacheKey = cacheScope?.storageKey;
  const gatewayUrl = getGatewayUrl();
  const requestVersion = useRef(0);
  const [systemDark, setSystemDark] = useState(() => typeof window !== "undefined" && (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false));
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => initialTheme(cacheScope, fallbackTheme, gatewayUrl));

  useEffect(() => {
    if (!cacheScope) return;
    const cachedTheme = loadShellSnapshot(cacheScope)?.theme;
    if (cachedTheme) setTheme(normalizeTheme(cachedTheme, fallbackTheme));
  }, [cacheKey, cacheScope, fallbackTheme]);

  // Fetch theme from server on mount
  useEffect(() => {
    const controller = new AbortController();
    const version = ++requestVersion.current;
    let readSucceeded = false;
    setLoaded(false);
    setLoadError(false);
    fetchTheme(fallbackTheme, controller.signal, (ok) => {
      readSucceeded = ok;
      if (!controller.signal.aborted && version === requestVersion.current) { setLoaded(ok); setLoadError(!ok); }
    }).then((nextTheme) => {
      if (!readSucceeded || controller.signal.aborted || version !== requestVersion.current) return;
      setTheme(nextTheme);
      saveShellSnapshot(cacheScope, { theme: nextTheme });
    });

    return () => controller.abort();
  }, [fallbackTheme, cacheKey, cacheScope, gatewayUrl]);

  useEffect(() => {
    const message = takeThemeNotice(theme);
    if (message) toast(message);
  }, [theme]);

  useEffect(() => {
    rememberTheme(gatewayUrl, theme);
    applyTheme(theme);
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const updateMode = () => {
      setSystemDark(media?.matches ?? false);
      if (theme.appearance?.mode === "system") applyTheme(theme);
    };
    media?.addEventListener?.("change", updateMode);
    return () => media?.removeEventListener?.("change", updateMode);
  }, [gatewayUrl, theme]);

  useEffect(() => {
    const update = (event: Event) => {
      const detail = (event as CustomEvent<{ gatewayUrl: string; theme: Theme }>).detail;
      if (detail.gatewayUrl !== gatewayUrl) return;
      requestVersion.current++;
      setLoaded(true); setLoadError(false);
      setTheme(detail.theme);
      saveShellSnapshot(cacheScope, { theme: detail.theme });
    };
    window.addEventListener("matrix-theme-saved", update);
    return () => window.removeEventListener("matrix-theme-saved", update);
  }, [gatewayUrl, cacheScope]);

  useFileWatcher((path, event) => {
    if (path === "system/theme.json" && event !== "unlink") {
      const version = ++requestVersion.current;
      let readSucceeded = false;
      fetchTheme(fallbackTheme, undefined, (ok) => {
        readSucceeded = ok;
        if (version === requestVersion.current) { setLoaded(wasLoaded => ok || wasLoaded); setLoadError(!ok); }
      }).then((nextTheme) => {
        if (!readSucceeded || version !== requestVersion.current) return;
        setTheme(nextTheme);
        saveShellSnapshot(cacheScope, { theme: nextTheme });
      });
    }
  });

  const resolvedTheme = useMemo(() => resolveTheme(theme, systemDark), [theme, systemDark]);
  return { theme: resolvedTheme, loaded, loadError, writePending };
}

export function useTheme(options: ShellCacheHookOptions = {}) {
  return useThemeState(options).theme;
}

export class AppearanceConflictError extends Error {}
export async function saveTheme(
  theme: Theme,
  options: ShellCacheHookOptions & { appearancePatch?: Partial<AppearancePreferences> } = {},
): Promise<void> {
  const gatewayUrl = getGatewayUrl();
  if (themeWriteInFlight) throw new Error("Appearance update already in progress");
  const admittedWrite = { gatewayUrl };
  themeWriteInFlight = admittedWrite;
  notifyThemeWrites();
  try {
    const { appearancePatch } = options;
    const body = appearancePatch ? { baseRevision: theme.revision ?? 0, appearance: appearancePatch } : theme;
    const res = await fetch(`${gatewayUrl}/api/settings/theme`, {
      signal: AbortSignal.timeout(10_000),
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 409) throw new AppearanceConflictError("Theme changed elsewhere");
    if (!res.ok) throw new Error("Failed to save theme");
    const result: unknown = await res.json?.();
    const saved = isRecord(result) && isRecord(result.theme) ? normalizeTheme(result.theme) : theme;
    saveShellSnapshot(options.cacheScope, { theme: saved });
    rememberTheme(gatewayUrl, saved);
    if (typeof document !== "undefined") {
      applyTheme(saved);
      window.dispatchEvent(new CustomEvent("matrix-theme-saved", { detail: { gatewayUrl, theme: saved } }));
    }
  } finally {
    if (themeWriteInFlight === admittedWrite) {
      themeWriteInFlight = null;
      notifyThemeWrites();
    }
  }
}

/**
 * Re-reads system/theme.json now and publishes it like a save, so a Settings › Appearance gallery apply repaints at
 * once instead of after the file-watcher round trip. A failed read changes nothing.
 */
export async function repaintThemeFromAccount(): Promise<void> {
  const gatewayUrl = getGatewayUrl();
  let ok = false;
  const theme = await fetchTheme(DEFAULT_THEME, undefined, (read) => { ok = read; });
  if (!ok || typeof document === "undefined") return;
  rememberTheme(gatewayUrl, theme);
  applyTheme(theme);
  window.dispatchEvent(new CustomEvent("matrix-theme-saved", { detail: { gatewayUrl, theme } }));
}

/** Test hook: clear the module-local current-runtime theme snapshot. */
export function resetThemeRuntimeCacheForTests(): void {
  themeRuntimeCache = null;
  themeWriteInFlight = null;
  notifyThemeWrites();
}

function settingsFetchSignal(signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(10_000);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

async function fetchTheme(defaultTheme: Theme = DEFAULT_THEME, signal?: AbortSignal, onRead?: (ok: boolean) => void): Promise<Theme> {
  try {
    const gatewayUrl = getGatewayUrl();
    const res = await fetch(`${gatewayUrl}/api/settings/theme`, {
      signal: settingsFetchSignal(signal),
    });
    if (res.ok) {
      const theme = normalizeTheme(await res.json(), defaultTheme);
      onRead?.(true);
      return theme;
    }
  } catch (err: unknown) {
    if (signal?.aborted) return defaultTheme;
    console.warn("[theme] Failed to fetch theme:", err instanceof Error ? err.message : String(err));
  }
  onRead?.(false);
  return defaultTheme;
}
