export type SettingsPageId = "appearance" | "keyboard" | "notifications" | "agents" | "about";
export type SearchTarget = SettingsPageId | "computer";

type Entry = { readonly id: string; readonly label: string; readonly keywords?: string };

type PageInfo = { readonly title: string; readonly entries: readonly Entry[] };

export const settingsGroups: readonly {
  readonly id: string;
  readonly label: string;
  readonly pages: readonly SettingsPageId[];
}[] = [
  { id: "ai", label: "AI", pages: ["agents"] },
  { id: "interface", label: "Interface", pages: ["appearance", "keyboard", "notifications"] },
  { id: "advanced", label: "Advanced", pages: ["about"] },
];

export const settingsPages: Readonly<Record<SearchTarget, PageInfo>> = {
  appearance: {
    title: "Appearance",
    entries: [
      { id: "color-scheme", label: "Color scheme", keywords: "dark light mode system" },
      { id: "themes", label: "Themes", keywords: "theme preset palette colors duplicate import create json" },
      { id: "contrast", label: "Contrast", keywords: "text borders faint" },
      { id: "translucency", label: "Translucency", keywords: "transparency see through blur sidebar" },
      { id: "density", label: "Density", keywords: "compact comfortable rows spacing" },
      { id: "ui-font", label: "UI font size", keywords: "text size zoom larger smaller" },
      { id: "status-bar", label: "Show status bar", keywords: "bottom footer" },
      { id: "motion", label: "Reduce motion", keywords: "animation accessibility" },
    ],
  },
  keyboard: {
    title: "Keyboard shortcuts",
    entries: [
      { id: "place", label: "Place tab shortcuts", keywords: "modifier tabs 1-9" },
      { id: "computer", label: "Computer shortcuts", keywords: "modifier jump 1-9" },
      { id: "quick", label: "Quick select shortcuts", keywords: "pick computer project space" },
      { id: "navigation", label: "Navigation shortcuts", keywords: "back forward overview close go to search" },
      { id: "window", label: "Window shortcuts", keywords: "sidebar studio desktop shortcuts" },
      { id: "reset", label: "Reset shortcuts to defaults", keywords: "keymap restore" },
    ],
  },
  notifications: {
    title: "Notifications",
    entries: [
      { id: "needs-you", label: "An agent needs you", keywords: "approval question permission alert" },
      { id: "finished", label: "An agent finishes", keywords: "done complete" },
      { id: "failed", label: "An agent fails", keywords: "error crash" },
      { id: "desktop", label: "Desktop notifications", keywords: "system banner browser permission" },
      { id: "volume", label: "Notification volume", keywords: "sound loud quiet" },
      { id: "do-not-disturb", label: "Do not disturb", keywords: "mute silence quiet sound" },
    ],
  },
  agents: {
    title: "Agents & customization",
    entries: [
      { id: "guide", label: "Agent guide", keywords: "agents.md claude.md customize" },
      { id: "cli", label: "Command line", keywords: "matrix cli terminal commands" },
      { id: "installed", label: "Installed customizations", keywords: "custom themes mods remove" },
    ],
  },
  about: {
    title: "About",
    entries: [
      { id: "version", label: "Version", keywords: "app update release" },
      { id: "platform", label: "Platform", keywords: "macos windows linux browser system" },
    ],
  },
  computer: {
    title: "This computer",
    entries: [
      { id: "name", label: "Computer name", keywords: "rename identity" },
      { id: "icon", label: "Computer icon", keywords: "identity laptop desktop server cloud" },
      { id: "color", label: "Computer colour", keywords: "color identity tint" },
      { id: "connection", label: "Connection", keywords: "local ssh cloud relay" },
      { id: "status", label: "Status", keywords: "online offline reachable" },
    ],
  },
};

export type SearchResult = {
  readonly target: SearchTarget;
  readonly entryId: string | null;
  readonly label: string;
  readonly page: string;
};

const searchOrder: readonly SearchTarget[] = ["computer", "agents", "appearance", "keyboard", "notifications", "about"];

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

export const searchSettings = (query: string): readonly SearchResult[] => {
  const needles = words(query);
  if (needles.length === 0) return [];
  const matches = (haystack: string) => needles.every((needle) => haystack.includes(needle));
  const results: SearchResult[] = [];
  for (const target of searchOrder) {
    const info = settingsPages[target];
    const title = info.title.toLowerCase();
    if (matches(title)) {
      results.push({ target, entryId: null, label: info.title, page: info.title });
      continue;
    }
    for (const entry of info.entries) {
      if (matches(`${entry.label} ${entry.keywords ?? ""} ${title}`.toLowerCase())) {
        results.push({ target, entryId: entry.id, label: entry.label, page: info.title });
      }
    }
  }
  return results.slice(0, 30);
};

export const settingAnchor = (target: SearchTarget, entryId: string) => `setting-${target}-${entryId}`;
