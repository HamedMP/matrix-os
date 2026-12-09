import { osViewUsesBundledArtworkForLegacyIcon } from "@matrix-os/contracts";
import { appIconUrl, type MatrixApp } from "../apps/apps.api";
import type { Tab } from "../../stores/tabs";
import { bundledDesktopIconForPath } from "./bundled-desktop-icon";
export { bundledDesktopIconForPath } from "./bundled-desktop-icon";

export function desktopTabsWithLiveAppArtwork(
  tabs: Tab[],
  installedApps: MatrixApp[],
  platformHost: string,
  runtimeSlot: string,
): Tab[] {
  return tabs.map((tab) => {
    const path = tab.kind === "notes" ? "apps/notes/index.html"
      : tab.kind === "app" && tab.slug === "whiteboard" ? "apps/whiteboard/index.html" : undefined;
    const matches = path
      ? installedApps.filter((app) => app.path === path)
      : tab.kind === "app"
        ? installedApps.filter((app) => tab.appIdentity
          ? app.appIdentity === tab.appIdentity
          : app.slug === tab.slug)
        : [];
    if (matches.length !== 1) return tab;
    const installed = matches[0]!;
    const useBundledIcon = path && (!installed.iconUrl
      || osViewUsesBundledArtworkForLegacyIcon({ path, iconUrl: installed.iconUrl }));
    const icon = useBundledIcon
      ? bundledDesktopIconForPath(path)
      : appIconUrl(platformHost, installed, runtimeSlot) ?? tab.icon;
    return icon === tab.icon ? tab : { ...tab, icon };
  });
}
