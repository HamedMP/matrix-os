import { useCallback, useEffect, useMemo, useState } from "react";
import { BUILTIN_VIEW_SUMMARIES, type ViewList } from "@matrix-os/contracts/view-registry";
import type { ClientViewMode } from "@matrix-os/contracts/studio";
import { FONT_OPTIONS, MONO_FONT_OPTIONS, getThemeVariant, getUnifiedTheme } from "@matrix-os/brand/themes";
import { AppearanceControls, ThemePreview } from "@matrix-os/ui/appearance";
import { StudioAppearancePage, wallpaperTiles } from "@matrix-os/ui/settings";
import { studioHost } from "@matrix-os/ui/studio";
import type { ApiClient } from "../../../lib/api";
import { matrixClientFor, useDesktopStudioFlag } from "../../../lib/matrix-client";
import { useAppearance } from "../../../stores/appearance";
import { useConnection } from "../../../stores/connection";
import { useStudioShell } from "../../../stores/studio/studio-shell";
import { FILES_WORKSPACE_TAB_SPEC, useTabs } from "../../../stores/tabs";
import { requestFilesLocation } from "@matrix-os/ui/files-explorer";
import { useDesktopTerminalLooks } from "../../terminal/desktop-account-appearance";
import StudioThemesBlock from "./StudioThemesBlock";
import { ZoomCard } from "./AppearanceSection";

const BUILTIN_LIST = { items: BUILTIN_VIEW_SUMMARIES } as unknown as ViewList;
const BUNDLED = ["matrix-dawn.webp", "matrix-dusk.webp", "matrix-night.webp", "moraine-lake.jpg", "macos-light.svg", "xp-bliss.jpg", "win11-bloom.jpg"];
const MAX_TILES = 16;
const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
const options = { timeoutMs: 10_000, cache: "no-store" as const };

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read_failed"));
    reader.readAsDataURL(file);
  });
}

/** Wallpaper thumbnails through the session API (the files route needs the app's auth), revoked on change. */
function useWallpaperUrls(api: ApiClient | null, names: readonly string[] | null): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!api || !names) return;
    let current = true;
    const created: string[] = [];
    void Promise.all(names.slice(0, MAX_TILES).map(async (name) => {
      try {
        const blob = await api.getBlob(`/api/files/blob?path=${encodeURIComponent(`system/wallpapers/${name}`)}`, options);
        const url = URL.createObjectURL(blob);
        created.push(url);
        return [name, url] as const;
      } catch (failure: unknown) {
        console.warn("[appearance] wallpaper thumbnail unavailable", failure instanceof Error ? failure.name : typeof failure);
        return null;
      }
    })).then((entries) => {
      if (current) setUrls(Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry !== null)));
      else for (const url of created) URL.revokeObjectURL(url);
    });
    return () => { current = false; for (const url of created) URL.revokeObjectURL(url); };
  }, [api, names]);
  return urls;
}

/** Electron adapter for the shared Studio Appearance page (Figma 3g.13; t14m: host adapters only). */
export default function StudioAppearanceSection() {
  const appearance = useAppearance();
  const api = useConnection((state) => state.api);
  const viewsApi = useDesktopStudioFlag("studio_v2_api");
  const active = useStudioShell((state) => state.active);
  const lastNonStudioView = useStudioShell((state) => state.lastNonStudioView);
  const setView = useStudioShell((state) => state.setView);
  const terminal = useDesktopTerminalLooks();
  const runtimeSlot = useConnection((state) => state.runtimeSlot);

  const [views, setViews] = useState<ViewList | null>(null);
  useEffect(() => {
    if (!api || !viewsApi) { setViews(BUILTIN_LIST); return; }
    let current = true;
    matrixClientFor(api).views.list().then(
      (list) => { if (current) setViews(list); },
      (failure: unknown) => {
        console.warn("[appearance] views unavailable", failure instanceof Error ? failure.name : typeof failure);
        if (current) setViews(BUILTIN_LIST);
      },
    );
    return () => { current = false; };
  }, [api, viewsApi]);

  const [names, setNames] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!api) return;
    try {
      const [list, config] = await Promise.all([
        api.get<{ wallpapers?: string[] }>("/api/settings/wallpapers", options),
        api.get<{ background?: { type?: string; name?: string } }>("/api/settings/desktop", options),
      ]);
      setNames([...new Set([...BUNDLED, ...(list.wallpapers ?? [])])]);
      setSelected(config.background?.type === "wallpaper" ? config.background.name ?? null : null);
    } catch (failure: unknown) {
      console.warn("[appearance] wallpapers unavailable", failure instanceof Error ? failure.name : typeof failure);
      setNames(BUNDLED);
    }
  }, [api]);
  // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- loads the wallpaper list and selection from the session's computer; setState lands in the async callback.
  useEffect(() => { void load(); }, [load]);
  const urls = useWallpaperUrls(api, names);
  const tiles = useMemo(() => names && wallpaperTiles(names, (name) => urls[name] ?? ""), [names, urls]);

  async function selectWallpaper(name: string) {
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      await api.patch("/api/settings/desktop", { background: { type: "wallpaper", name } }, options);
      setSelected(name);
    } catch (failure: unknown) {
      console.warn("[appearance] wallpaper not saved", failure instanceof Error ? failure.name : typeof failure);
      setError("Couldn't save the wallpaper. Try again.");
    } finally { setBusy(false); }
  }

  async function uploadWallpaper(file: File) {
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/settings/wallpaper", { name: file.name, data: await readFile(file) }, { timeoutMs: 30_000 });
      await load();
    } catch (failure: unknown) {
      console.warn("[appearance] wallpaper upload failed", failure instanceof Error ? failure.name : typeof failure);
      setError("Couldn't add that image. Try a PNG, JPEG or WebP.");
    } finally { setBusy(false); }
  }

  const currentView = active ? "studio" : lastNonStudioView === "canvas" ? "canvas" : "desktop";
  const variant = appearance.editorVariant ?? getThemeVariant(appearance.themeId, appearance.resolvedMode, appearance.customTheme);
  const themeId = appearance.serverTheme?.themeId ?? appearance.themeId;
  const font = (FONT_OPTIONS.find((option) => option.id === appearance.fontId) ?? FONT_OPTIONS[0]).family;
  const mono = (MONO_FONT_OPTIONS.find((option) => option.id === appearance.monoFontId) ?? MONO_FONT_OPTIONS[0]).family;
  const controls = (pickers: boolean) => appearance.hydrated
    ? <AppearanceControls showThemePickers={pickers} showPreview={false} value={appearance} resolvedMode={appearance.resolvedMode}
      pending={appearance.pending} error={appearance.error} onChange={appearance.update} />
    : <p role={appearance.error ? "alert" : "status"}>{appearance.error ?? "Loading appearance…"}</p>;

  return (
    <StudioAppearancePage
      themes={<StudioThemesBlock onOpenFolder={() => {
        // WS-9 one-shot request (expires in 10 s), then Files claims it: ~/system/themes on this computer.
        requestFilesLocation({ computerId: `computer:${runtimeSlot}`, path: "system/themes" });
        useTabs.getState().openTab(FILES_WORKSPACE_TAB_SPEC);
      }}>{(galleryReady) => galleryReady ? null : controls(true)}</StudioThemesBlock>}
      skins={{ views, currentView, onSelect: (view) => setView(view as ClientViewMode), onManageViews: () => studioHost.host.openSettings("views-plugins") }}
      wallpaper={api ? { tiles, selected, onSelect: (name) => void selectWallpaper(name), onUpload: (file) => void uploadWallpaper(file), busy, error } : null}
      view={{ value: currentView, onChange: (view) => setView(view) }}
      terminal={terminal}
      // Rex material = macOS window vibrancy (WS-3 reads translucentSidebar); per device, off the Mac it reads 'macOS app only'.
      material={isMac
        ? { state: { supported: true, enabled: appearance.translucentSidebar }, onChange: appearance.setTranslucentSidebar }
        : { state: { supported: false, enabled: false } }}
      preview={{ label: `Studio view · ${getUnifiedTheme(themeId).name} theme`, content: <ThemePreview variant={variant} fontFamily={font} monoFamily={mono} /> }}
      more={<>{controls(false)}<ZoomCard /></>}
    />
  );
}
