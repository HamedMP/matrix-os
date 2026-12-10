import { create } from 'zustand';
import { applyUnifiedTheme, type ResolvedThemeMode, type ThemeMode } from '../design/themes/apply';
import { FONT_OPTIONS, MONO_FONT_OPTIONS, getThemeVariant, isThemeId, type UnifiedThemeVariant } from '../design/themes';
import { DEFAULT_APPEARANCE, normalizeAppearance, type AppearancePreferences } from '@matrix-os/brand/themes/preferences';
import { invoke, onEvent } from '../lib/operator';
import { paintStudioFonts, studioFontVars } from '@matrix-os/brand/themes/studio-palette';
import type { ThemeActive } from '@matrix-os/contracts/theme-file';
import { accountThemeWriter, watchAccountAppearance } from './appearance-account-sync';
import { isMatrixClientError } from '@matrix-os/client';
import { paintActiveTheme, takeThemeNotice } from './appearance-server-theme';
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
  /** 3g.13 Material 'Rex material': macOS window vibrancy (WS-3 reads it). Per device, stored with zoom; default on. */
  translucentSidebar: boolean;
  setTranslucentSidebar: (on: boolean) => void;
  appliedTheme: AppliedAppearanceTheme | null;
  /** The painted theme (account or local), so editors match the window instead of the cached local themeId. */
  editorVariant: UnifiedThemeVariant | null;
  /** The owner's theme from system/theme.json (studio_v2_api); null keeps local appearance. */
  serverTheme: ThemeActive | null;
  refreshServerTheme: () => Promise<void>;
  load: () => Promise<void>;
  update: (patch: Partial<AppearancePreferences>) => Promise<void>;
  setMode: (mode: ThemeMode) => Promise<void>;
  setThemeId: (themeId: string) => Promise<void>;
  setZoom: (factor: number) => void;
}
function apply(value: AppearancePreferences, serverTheme: ThemeActive | null = null): Pick<AppearanceState, 'resolvedMode' | 'appliedTheme' | 'editorVariant'> {
  const painted = serverTheme
    ? paintActiveTheme(serverTheme)
    : applyUnifiedTheme(value.themeId, value.mode, value.customTheme);
  // The Windows titlebar overlay follows the root in useNativeWindowAppearance (Studio-aware).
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
  paintStudioFonts(root.style, studioFontVars(value.fontId, value.monoFontId));
  return { resolvedMode: painted.mode, appliedTheme: hostedAppTheme(painted, font, monoFont), editorVariant: painted.variant };
}
/** The theme editors paint: the window's painted variant, or the local lookup before the first paint. */
export function editorThemeVariant(painted: UnifiedThemeVariant | null, themeId: string, mode: ResolvedThemeMode, custom: AppearancePreferences['customTheme']): UnifiedThemeVariant {
  return painted ?? getThemeVariant(themeId, mode, custom);
}
function payload(value: AppearancePreferences, zoom: number, translucentSidebar: boolean) {
  return { theme: value.mode, themeId: value.themeId, fontId: value.fontId, monoFontId: value.monoFontId, customTheme: value.customTheme, zoom, translucentSidebar };
}
function applyZoomFactor(zoom: number): void {
  void invoke('app:set-zoom', { factor: zoom }).catch(error => console.warn('[appearance] zoom failed:', error));
}
export const useAppearance = create<AppearanceState>()((set, get) => {
  let unsubscribeZoom: (() => void) | null = null;
  let media: MediaQueryList | null = null;
  let unsubscribeMode: (() => void) | null = null;
  let accountSync: ReturnType<typeof watchAccountAppearance> | undefined;
  let localMode = DEFAULT_APPEARANCE.mode;
  let serverWritePending = false;
  function paintAccountTheme(active: ThemeActive) {
    const previous = get().serverTheme;
    if (previous && active.revision < previous.revision) return;
    if (!previous) localMode = get().mode;
    set({ serverTheme: active, mode: active.mode, ...apply(get(), active) });
    const notice = takeThemeNotice(active);
    if (notice) toast(notice);
  }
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
        try { await invoke('state:set', { key: 'appearance', value: payload({ ...get(), mode: get().serverTheme ? localMode : get().mode }, get().zoom, get().translucentSidebar) }); }
        catch (error) { console.warn('[appearance] persist failed:', error); set({ error: 'Could not save appearance. Please try again.' }); }
      }
      zoomWriting = false;
    })();
  }
  function wireEvents(): void {
    unsubscribeMode?.();
    unsubscribeZoom = onEvent('app:zoom-changed', ({ factor }) => {
      set({ zoom: clampZoom(factor) });
      if (!get().hydrated) return;
      zoomDirty = true;
      if (!get().pending) persistZoom();
    });
    media = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    const listener = () => {
      const current = get();
      if (current.mode === 'system') set(apply(current, current.serverTheme));
    };
    media?.addEventListener?.('change', listener);
    accountSync = watchAccountAppearance(paintAccountTheme, () => {
      const local = { ...get(), mode: localMode };
      set({ serverTheme: null, mode: localMode, ...apply(local), ...(serverWritePending ? { pending: false } : {}) });
      serverWritePending = false;
    });
    const onFocus = () => { void get().refreshServerTheme(); };
    window.addEventListener('focus', onFocus);
    const cleanup = () => {
      unsubscribeZoom?.();
      unsubscribeZoom = null;
      accountSync?.close();
      accountSync = undefined;
      window.removeEventListener('pagehide', cleanup);
      media?.removeEventListener?.('change', listener);
      window.removeEventListener('focus', onFocus);
    };
    window.addEventListener('pagehide', cleanup);
    unsubscribeMode = cleanup;
  }
  return {
    ...DEFAULT_APPEARANCE, resolvedMode: "light", appliedTheme: null, editorVariant: null, translucentSidebar: true, zoom: DEFAULT_ZOOM, hydrated: false, pending: false, error: null,
    serverTheme: null,
    refreshServerTheme: async () => { await accountSync?.refresh(); },
    load: async () => {
      const loadRevision = revision;
      try {
        const result = await invoke('state:get', { key: 'appearance' });
        if (revision !== loadRevision) return;
        const value = result.value && typeof result.value === 'object' ? result.value as Record<string, unknown> : {};
        const preferences = normalizeAppearance({ ...value, mode: value.theme });
        const zoom = typeof value.zoom === 'number' ? clampZoom(value.zoom) : 1;
        const translucentSidebar = typeof value.translucentSidebar === 'boolean' ? value.translucentSidebar : true;
        unsubscribeMode?.();
        unsubscribeMode = null;
        localMode = preferences.mode;
        set({ ...preferences, ...apply(preferences), zoom, translucentSidebar, hydrated: true });
        applyZoomFactor(zoom);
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
      const session = accountSync?.current();
      if (server && session && (patch.themeId !== undefined || patch.mode !== undefined)) {
        // system/theme.json has one writer (WS-2 themes.apply); never optimistic past a conflict.
        serverWritePending = true;
        set({ pending: true, error: null });
        try {
          const next = await accountThemeWriter(session.api).apply({
            baseRevision: server.revision,
            ...(patch.themeId !== undefined ? { themeId: patch.themeId } : {}),
            ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
          });
          if (accountSync?.current() !== session) return;
          paintAccountTheme(next);
          serverWritePending = false;
          set({ pending: false });
        } catch (error) {
          if (accountSync?.current() !== session) return;
          serverWritePending = false;
          const conflict = isMatrixClientError(error) && error.code === 'conflict';
          set({ pending: false, error: conflict ? 'Theme changed on another device. Showing the latest.' : 'Could not save appearance. Please try again.' });
          if (conflict) await get().refreshServerTheme();
        }
        return;
      }
      const next = normalizeAppearance({ ...get(), mode: server ? localMode : get().mode, ...patch });
      revision++;
      set({ pending: true, error: null });
      try {
        await zoomWriter;
        const savedZoom = get().zoom;
        await invoke('state:set', { key: 'appearance', value: payload(next, savedZoom, get().translucentSidebar) });
        localMode = next.mode;
        const active = get().serverTheme;
        set({ ...next, mode: active?.mode ?? localMode, ...apply(next, active), pending: false });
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
    // Per-device like zoom, so it rides the same coalesced local writer.
    setTranslucentSidebar: on => { if (!get().hydrated) return; set({ translucentSidebar: on }); persistZoom(); },
  };
});
export function resolvedAppearanceMode(): ResolvedThemeMode { return useAppearance.getState().resolvedMode; }
