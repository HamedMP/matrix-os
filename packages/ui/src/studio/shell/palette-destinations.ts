import { Settings, Square } from "lucide-react";
import { useVisibleSettingsPages } from "../../settings/SettingsFrame.js";
import type { TabView } from "./TabBar.js";
import { studioHost } from "../registry/studio-host.js";
import type { StudioPaletteItem } from "./StudioPalette.js";

export function useStudioSettingsPaletteItems(isFlagOn: (flag: string) => boolean): StudioPaletteItem[] {
  return useVisibleSettingsPages({ flagOn: isFlagOn }).map((page) => ({
    id: "settings:" + page.id,
    label: page.label,
    context: "Settings",
    icon: Settings,
    keywords: page.keywords,
    run: () => studioHost.host.openSettings(page.id),
  }));
}


export function studioTabPaletteItems(tabs: readonly TabView[], activate: (tabId: string) => void): StudioPaletteItem[] {
  return tabs.map((tab) => ({
    id: `open-tab:${tab.id}`,
    label: tab.title,
    context: tab.computer.name,
    icon: tab.icon ?? Square,
    run: () => activate(tab.id),
  }));
}
