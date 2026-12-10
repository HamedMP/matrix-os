"use client";

import { useMemo, type ReactNode } from "react";
import { AccountThemeGallery, type ThemeGalleryBinding } from "@matrix-os/ui/theme-gallery";
import { getShellMatrixClient, useStudioFlag } from "@/lib/matrix-client";
import { repaintThemeFromAccount } from "@/hooks/useTheme";

export function StudioThemesBlock({ onOpenFolder, children }: {
  onOpenFolder?: () => void;
  children?: (hideLocalPickers: boolean) => ReactNode;
}) {
  const enabled = useStudioFlag("studio_v2_api");
  const binding = useMemo<ThemeGalleryBinding | null>(() => {
    if (!enabled) return null;
    const client = getShellMatrixClient();
    // Repaint right after an apply instead of waiting for the theme.json watcher (fid-polish, QA 9d3d279865).
    return { client, writer: () => client.themes, isCurrent: () => client.flags.get("studio_v2_api"),
      repaint: () => { void repaintThemeFromAccount(); } };
  }, [enabled]);
  return <AccountThemeGallery binding={binding} onOpenFolder={onOpenFolder}>{children}</AccountThemeGallery>;
}
