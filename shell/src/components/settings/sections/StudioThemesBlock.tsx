"use client";

import { useMemo, type ReactNode } from "react";
import { AccountThemeGallery, type ThemeGalleryBinding } from "@matrix-os/ui/theme-gallery";
import { getShellMatrixClient, useStudioFlag } from "@/lib/matrix-client";

export function StudioThemesBlock({ onOpenFolder, children }: {
  onOpenFolder?: () => void;
  children?: (hideLocalPickers: boolean) => ReactNode;
}) {
  const enabled = useStudioFlag("studio_v2_api");
  const binding = useMemo<ThemeGalleryBinding | null>(() => {
    if (!enabled) return null;
    const client = getShellMatrixClient();
    return { client, writer: () => client.themes, isCurrent: () => client.flags.get("studio_v2_api") };
  }, [enabled]);
  return <AccountThemeGallery binding={binding} onOpenFolder={onOpenFolder}>{children}</AccountThemeGallery>;
}
