import { create } from 'zustand';
import { applyUnifiedTheme, type ResolvedThemeMode, type ThemeMode } from '../design/themes/apply';
import { FONT_OPTIONS, MONO_FONT_OPTIONS, isThemeId } from '../design/themes';
import { DEFAULT_APPEARANCE, normalizeAppearance, type AppearancePreferences } from '@matrix-os/brand/themes/preferences';
import { invoke, onEvent } from '../lib/operator';
import { desktopPlatform } from '../lib/desktop-platform';
import { syncsNativeTitlebarOverlay } from '../lib/titlebar-chrome';
import type { ThemeActive } from '@matrix-os/contracts/theme-file';
import { useConnection } from './connection';
import { ThemeRevisionConflict, applyActiveTheme, paintActiveTheme, readActiveTheme, serverThemesEnabled, takeThemeNotice } from './appearance-server-theme';
import { hostedAppTheme, type AppliedAppearanceTheme } from './appearance-app-theme';
import { toast } from 'sonner';

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 2;
export const DEFAULT_ZOOM = 1;
export const ZOOM_STEP = 0.1;
function clampZoom(factor: number): number {
  return Number.isFinite(factor) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(factor * 10) / 10)) : DEFAULT_ZOOM;
}
interface AppearanceState extends AppearancePreferences {
  resolvedMode: ResolvedThemeMode; zoom: number; hydrated: boolean; pending: boolean; error: string | null;
  appliedTheme: AppliedAppearanceTheme | null;
  /** The owner's theme from system/theme.json (studio_v2_api); null keeps local appearance. */
  serverTheme: ThemeActive | null;
  refreshServerTheme: () => Promise<void>;
  load: () => Promise<void>;
  update: (patch: Partial<AppearancePreferences>) => Promise<void>;
  setMode: (mode: ThemeMode) => Promise<void>;
  setThemeId: (themeId: string) => Promise<void>;
  setZoom: (factor: number) => void;
}
function apply(value: AppearancePreferences, serverTheme: ThemeActive | null = null): Pick<AppearanceState, 'resolvedMode' | 'appliedTheme'> {
  const painted = serverTheme
    ? paintActiveTheme(serverTheme)
    : applyUnifiedTheme(value.themeId, value.mode, value.customTheme);
  if (syncsNativeTitlebarOverlay(desktopPlatform(), window.location.search)) {
    void invoke('window:set-titlebar-overlay', { color: painted.chrome.surface0, symbolColor: painted.chrome.foreground })
      .catch(error => console.warn('[appearance] titlebar overlay failed:', error));
  }
  const root = document.documentElement;
  // Shared Settings components use the same semantic colors as the Web shell.
  const { chrome } = painted;
  const settingsColors = {
    '--card': chrome.card,
    '--card-foreground': chrome.cardForeground,
    '--border': chrome.border,
    '--muted-foreground': chrome.mutedForeground,
    '--popover': chrome.popover,
    '--popover-foreground': chrome.popoverForeground,
    '--primary': chrome.primary,
    '--primary-foreground': chrome.primaryForeground,
  };
  for (const [name, color] of Object.entries(settingsColors)) root.style.setProperty(name, color);
  const font = (FONT_OPTIONS.find(f => f.id === value.fontId) ?? FONT_OPTIONS[0]).family;
  const monoFont = (MONO_FONT_OPTIONS.find(f => f.id === value.monoFontId) ?? MONO_FONT_OPTIONS[0]).family;
  root.style.colorScheme = painted.mode;
  root.style.setProperty('--font-ui', font);
  root.style.setProperty('--font-mono', monoFont);
  return { resolvedMode: painted.mode, appliedTheme: hostedAppTheme(painted, font, monoFont) };
}
function payload(value: AppearancePreferences, zoom: number) {
  return { theme: value.mode, themeId: value.themeId, fontId: value.fontId, monoFontId: value.monoFontId, customTheme: value.customTheme, zoom };
}
function applyZoomFactor(zoom: number): void {
  void invoke('app:set-zoom', { factor: zoom }).catch(error => console.warn('[appearance] zoom failed:', error));
}
export const useAppearance = create<AppearanceState>()((set, get) => {
  let unsubscribeZoom: (() => void) | null = null;
  let media: MediaQueryList | null = null;
  let unsubscribeMode: (() => void) | null = null;
  let revision = 0;
  // Bounded, coalesced zoom writes; appearance edits wait for this writer.
  let zoomWriter: Promise<void> = Promise.resolve();
  let zoomDirty = false;
  let zoomWriting = false;
  function persistZoom(): void {
    zoomDirty = true;
    if (zoomWriting) return;
    zoomWriting = true;
    zoomWriter = (async () => {
      while (zoomDirty) {
        zoomDirty = false;
        try { await invoke('state:set', { key: 'appearance', value: payload(get(), get().zoom) }); }
        catch (error) { console.warn('[appearance] persist failed:', error); set({ error: 'Could not save appearance. Please try again.' }); }
      }
      zoomWriting = false;
    })();
  }
  function wireEvents(): void {
    unsubscribeZoom?.();
    unsubscribeZoom = onEvent('app:zoom-changed', ({ factor }) => {
      set({ zoom: clampZoom(factor) });
      if (!get().hydrated) return;
      zoomDirty = true;
      if (!get().pending) persistZoom();
    });
    unsubscribeMode?.();
    media = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    const listener = () => {
      const current = get();
      if (current.mode === 'system') set(apply(current, current.serverTheme));
    };
    media?.addEventListener?.('change', listener);
    // Theme changes from Web or another device (system/theme.json) show when the window comes back.
    const onFocus = () => { void get().refreshServerTheme(); };
    window.addEventListener('focus', onFocus);
    unsubscribeMode = () => {
      media?.removeEventListener?.('change', listener);
      window.removeEventListener('focus', onFocus);
    };
  }
  return {
    ...DEFAULT_APPEARANCE, resolvedMode: "light", appliedTheme: null, zoom: DEFAULT_ZOOM, hydrated: false, pending: false, error: null,
    serverTheme: null,
    refreshServerTheme: async () => {
      const api = useConnection.getState().api;
      if (!serverThemesEnabled() || !api) return;
      try {
        const active = await readActiveTheme(api);
        set({ serverTheme: active, mode: active.mode, ...apply(get(), active) });
        const notice = takeThemeNotice();
        if (notice) toast(notice);
      } catch (error) {
        // Keep painting the local cache; the next focus or change tries again.
        console.warn('[appearance] theme read failed:', error instanceof Error ? error.name : typeof error);
      }
    },
    load: async () => {
      const loadRevision = revision;
      try {
        const result = await invoke('state:get', { key: 'appearance' });
        if (revision !== loadRevision) return;
        const value = result.value && typeof result.value === 'object' ? result.value as Record<string, unknown> : {};
        const preferences = normalizeAppearance({ ...value, mode: value.theme });
        const zoom = typeof value.zoom === 'number' ? clampZoom(value.zoom) : 1;
        set({ ...preferences, ...apply(preferences), zoom, hydrated: true });
        applyZoomFactor(zoom);
        void get().refreshServerTheme();
      } catch (error) {
        console.warn('[appearance] load failed:', error);
        set({ hydrated: false, error: 'Could not load appearance. Reload before making changes.', ...apply(get()) });
        applyZoomFactor(get().zoom);
      }
      wireEvents();
    },
    update: async patch => {
      if (get().pending || !get().hydrated) return;
      const server = get().serverTheme;
      const api = useConnection.getState().api;
      if (server && api && (patch.themeId !== undefined || patch.mode !== undefined)) {
        // system/theme.json has one writer (WS-2 themes.apply); never optimistic past a conflict.
        set({ pending: true, error: null });
        try {
          const next = await applyActiveTheme(api, {
            baseRevision: server.revision,
            ...(patch.themeId !== undefined ? { themeId: patch.themeId } : {}),
            ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
          });
          set({ serverTheme: next, mode: next.mode, ...apply(get(), next), pending: false });
        } catch (error) {
          set({ pending: false, error: error instanceof ThemeRevisionConflict ? 'Theme changed on another device. Showing the latest.' : 'Could not save appearance. Please try again.' });
          if (error instanceof ThemeRevisionConflict) await get().refreshServerTheme();
        }
        return;
      }
      const next = normalizeAppearance({ ...get(), ...patch });
      revision++;
      set({ pending: true, error: null });
      try {
        await zoomWriter;
        const savedZoom = get().zoom;
        await invoke('state:set', { key: 'appearance', value: payload(next, savedZoom) });
        set({ ...next, ...apply(next, get().serverTheme), pending: false });
        if (get().zoom !== savedZoom) zoomDirty = true;
      } catch (error) {
        console.warn('[appearance] persist failed:', error);
        set({ pending: false, error: 'Could not save appearance. Please try again.' });
      } finally {
        if (zoomDirty) persistZoom();
      }
    },
    setMode: mode => get().update({ mode }),
    setThemeId: async themeId => {
      // File and app themes come from system/theme.json, so only the server path accepts them.
      if (isThemeId(themeId) || (get().serverTheme && /^(file|app):[a-z0-9][a-z0-9-]{0,47}$/.test(themeId))) await get().update({ themeId });
    },
    setZoom: factor => { if (get().pending || !get().hydrated) return; const zoom = clampZoom(factor); set({ zoom }); applyZoomFactor(zoom); persistZoom(); },
  };
});
export function resolvedAppearanceMode(): ResolvedThemeMode { return useAppearance.getState().resolvedMode; }
