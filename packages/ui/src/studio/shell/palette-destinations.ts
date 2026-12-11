import { Layers, Settings, Square } from "lucide-react";
import type { StudioSpace } from "@matrix-os/contracts/studio";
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


export function studioSpacePaletteItems(spaces: readonly StudioSpace[], open: (id: string) => void): StudioPaletteItem[] {
  return spaces.map((space) => ({
    id: `space:${space.id}`, label: space.name, context: "Space", icon: Layers,
    run: () => open(`user:${space.id}`),
  }));
}
