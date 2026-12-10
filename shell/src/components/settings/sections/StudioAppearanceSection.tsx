"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BUILTIN_VIEW_SUMMARIES, type ViewList } from "@matrix-os/contracts/view-registry";
import type { ClientViewMode } from "@matrix-os/contracts/studio";
import { FONT_OPTIONS, MONO_FONT_OPTIONS, getThemeVariant, getUnifiedTheme } from "@matrix-os/brand/themes";
import { ThemePreview } from "@matrix-os/ui/appearance";
import { StudioAppearancePage, wallpaperTiles } from "@matrix-os/ui/settings";
import { getGatewayUrl } from "@/lib/gateway";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { saveDesktopConfigPatch, useDesktopConfig, BUNDLED_WALLPAPERS, wallpaperUrl } from "@/hooks/useDesktopConfig";
import { useAppearanceMode } from "@/hooks/use-appearance-mode";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";
import { useShellTerminalLooks } from "@/components/terminal/TerminalAccountAppearance";
import { getActiveContext, studioHost } from "@matrix-os/ui/studio";
import { requestFilesLocation } from "@matrix-os/ui/files-explorer";
import { ThemeSettings } from "../ThemeSettings";
import { StudioThemesBlock } from "./StudioThemesBlock";
import { AppearanceSection } from "./AppearanceSection";

const BUILTIN_LIST = { items: BUILTIN_VIEW_SUMMARIES } as unknown as ViewList;

function readWallpaperFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read_failed"));
    reader.readAsDataURL(file);
  });
}

/** Web adapter for the shared Studio Appearance page (Figma 3g.13; t14m: host adapters only). */
export function StudioAppearanceSection() {
  const flag = useShellFlagLookup();
  const appearance = useAppearanceMode();
  const config = useDesktopConfig();
  const active = useWebStudioShell((state) => state.active);
  const lastNonStudioView = useWebStudioShell((state) => state.lastNonStudioView);
  const setView = useWebStudioShell((state) => state.setView);
  const terminal = useShellTerminalLooks(appearance.resolvedMode);

  const [views, setViews] = useState<ViewList | null>(null);
  const viewsApi = flag("studio_v2_api");
  useEffect(() => {
    if (!viewsApi) { setViews(BUILTIN_LIST); return; }
    let current = true;
    getShellMatrixClient().views.list().then(
      (list) => { if (current) setViews(list); },
      (failure: unknown) => {
        console.warn("[appearance] views unavailable", failure instanceof Error ? failure.name : typeof failure);
        if (current) setViews(BUILTIN_LIST);
      },
    );
    return () => { current = false; };
  }, [viewsApi]);

  const [wallpapers, setWallpapers] = useState<string[] | null>(null);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [wallpaperError, setWallpaperError] = useState<string | null>(null);
  const loadWallpapers = useCallback(async () => {
    try {
      const response = await fetch(`${getGatewayUrl()}/api/settings/wallpapers`, { signal: AbortSignal.timeout(10_000) });
      const data = response.ok ? await response.json() as { wallpapers?: string[] } : {};
      setWallpapers([...new Set([...BUNDLED_WALLPAPERS, ...(data.wallpapers ?? [])])]);
    } catch (failure: unknown) {
      console.warn("[appearance] wallpapers unavailable", failure instanceof Error ? failure.name : typeof failure);
      setWallpapers([...BUNDLED_WALLPAPERS]);
    }
  }, []);
  // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- mount load of the wallpaper list from the gateway; setState lands in the async callback.
  useEffect(() => { void loadWallpapers(); }, [loadWallpapers]);
  const tiles = useMemo(() => wallpapers && wallpaperTiles(wallpapers, (name) => wallpaperUrl(name, getGatewayUrl())), [wallpapers]);

  async function selectWallpaper(name: string) {
    setWallpaperBusy(true);
    setWallpaperError(null);
    try { await saveDesktopConfigPatch({ background: { type: "wallpaper", name } }); }
    catch (failure: unknown) {
      console.warn("[appearance] wallpaper not saved", failure instanceof Error ? failure.name : typeof failure);
      setWallpaperError("Couldn't save the wallpaper. Try again.");
    } finally { setWallpaperBusy(false); }
  }

  async function uploadWallpaper(file: File) {
    setWallpaperBusy(true);
    setWallpaperError(null);
    try {
      const response = await fetch(`${getGatewayUrl()}/api/settings/wallpaper`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, data: await readWallpaperFile(file) }), signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`upload_failed_${response.status}`);
      await loadWallpapers();
    } catch (failure: unknown) {
      console.warn("[appearance] wallpaper upload failed", failure instanceof Error ? failure.name : typeof failure);
      setWallpaperError("Couldn't add that image. Try a PNG, JPEG or WebP.");
    } finally { setWallpaperBusy(false); }
  }

  const currentView = active ? "studio" : lastNonStudioView === "canvas" ? "canvas" : "desktop";
  const background = config.background;
  const value = appearance.value;
  const variant = getThemeVariant(value.themeId, appearance.resolvedMode, value.customTheme);
  const font = (FONT_OPTIONS.find((option) => option.id === value.fontId) ?? FONT_OPTIONS[0]).family;
  const mono = (MONO_FONT_OPTIONS.find((option) => option.id === value.monoFontId) ?? MONO_FONT_OPTIONS[0]).family;

  return (
    <StudioAppearancePage
      themes={<StudioThemesBlock onOpenFolder={() => {
        // WS-9 one-shot request (expires in 10 s), then Files claims it: ~/system/themes on this computer.
        const computerId = getActiveContext().computerId ?? "computer:primary";
        requestFilesLocation({ computerId, path: "system/themes" });
        studioHost.host.openTab({ kind: "builtin", computerId, path: "__file-browser__" }, { title: "Files" });
      }}>{(galleryReady) => galleryReady ? null : <ThemeSettings showPreview={false} />}</StudioThemesBlock>}
      skins={{ views, currentView, onSelect: (view) => setView(view as ClientViewMode), onManageViews: () => studioHost.host.openSettings("views-plugins") }}
      wallpaper={{ tiles, selected: background.type === "wallpaper" ? background.name : null, onSelect: (name) => void selectWallpaper(name),
        onUpload: (file) => void uploadWallpaper(file), busy: wallpaperBusy, error: wallpaperError }}
      view={{ value: currentView, onChange: (view) => setView(view) }}
      terminal={terminal.state.status === "unavailable" ? null : terminal}
      material={{ state: { supported: false, enabled: false } }}
      preview={{ label: `Studio view · ${getUnifiedTheme(value.themeId).name} theme`,
        content: <ThemePreview variant={variant} fontFamily={font} monoFamily={mono} /> }}
      more={<>
        <ThemeSettings showThemePickers={false} showPreview={false} />
        <AppearanceSection only="background-dock" />
      </>}
    />
  );
}
