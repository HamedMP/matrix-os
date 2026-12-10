import { useMemo, type ReactNode } from "react";
import { AccountThemeGallery, type ThemeGalleryBinding } from "@matrix-os/ui/theme-gallery";
import { useConnection } from "../../../stores/connection";
import { useAppearance } from "../../../stores/appearance";
import { accountThemeWriter } from "../../../stores/appearance-account-sync";
import { matrixClientFor, useDesktopStudioFlag } from "../../../lib/matrix-client";

export default function StudioThemesBlock({ children, onOpenFolder }: { children?: (hideLocalPickers: boolean) => ReactNode; onOpenFolder?: () => void }) {
  const studio = useDesktopStudioFlag("studio_v2");
  const themeApi = useDesktopStudioFlag("studio_v2_api");
  const api = useConnection(state => state.api);
  const refresh = useAppearance(state => state.refreshServerTheme);
  const binding = useMemo<ThemeGalleryBinding | null>(() => {
    if (!studio || !themeApi || !api) return null;
    const client = matrixClientFor(api);
    return {
      client,
      writer: () => accountThemeWriter(api),
      isCurrent: () => useConnection.getState().api === api && client.flags.get("studio_v2") && client.flags.get("studio_v2_api"),
      repaint: () => { void refresh(); },
    };
  }, [studio, themeApi, api, refresh]);
  return <AccountThemeGallery binding={binding} onOpenFolder={onOpenFolder}>{children}</AccountThemeGallery>;
}
