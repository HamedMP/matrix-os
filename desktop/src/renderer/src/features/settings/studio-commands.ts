import { registerStudioCommand } from "@matrix-os/ui/studio";
import { settingsPages, type SettingsPage } from "@matrix-os/ui/settings";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";

/**
 * Every Settings page, and Upgrade / Sign out / Export, in the Studio ⌘K
 * palette (spec 2792 LC-27), through WS-3's registerStudioCommand. Pages
 * other workstreams register later get a command too.
 */
function openSettings(pageId: string): void {
  useUi.getState().requestSettingsSection(pageId);
  useTabs.getState().openTab({ kind: "settings", title: "Settings" });
}

const ACTIONS = [
  { id: "lifecycle.upgrade", title: "Upgrade plan", page: "billing", keywords: ["billing", "starter", "builder", "max"] },
  { id: "lifecycle.sign-out", title: "Sign out", page: "account", keywords: ["log out", "account"] },
  { id: "lifecycle.export", title: "Export my data", page: "account", keywords: ["download", "backup", "delete account"] },
] as const;

let started = false;

export function ensureDesktopSettingsCommands(): void {
  if (started) return;
  started = true;
  const commanded = new Set<string>();
  const add = (page: SettingsPage) => {
    if (commanded.has(page.id) || commanded.size >= 64) return;
    commanded.add(page.id);
    registerStudioCommand({
      id: `settings.${page.id}`,
      title: `Settings: ${page.label}`,
      group: "Settings",
      keywords: page.keywords ?? [],
      flag: page.flag ?? "studio_v2_lifecycle",
      run: () => openSettings(page.id),
    });
  };
  settingsPages.list().forEach(add);
  settingsPages.subscribe(() => settingsPages.list().forEach(add));
  for (const action of ACTIONS) {
    registerStudioCommand({
      id: action.id, title: action.title, group: "Account", keywords: action.keywords,
      flag: "studio_v2_lifecycle", run: () => openSettings(action.page),
    });
  }
}
