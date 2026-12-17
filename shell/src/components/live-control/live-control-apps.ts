import { findAppByName } from "@/components/desktop/desktop-app-routing";
import { resolveWebDesktopBuiltInLaunch } from "@/lib/web-desktop-app-launch";

export interface LiveControlApp { name: string; path: string }

/**
 * The apps Live Control may open by name. An app that opens in a new browser
 * window is left out: a page may only open one when the owner clicks, so
 * asking for it by voice would silently do nothing.
 */
export function liveControlApps<T extends LiveControlApp>(apps: readonly T[]): T[] {
  return apps.filter((app) => {
    const launch = resolveWebDesktopBuiltInLaunch(app.path);
    return launch?.kind !== "external" && launch?.kind !== "external-code";
  });
}

/** Opens the app a spoken or typed name means; false when nothing matches. */
export function openLiveControlApp(
  apps: readonly LiveControlApp[],
  query: string,
  open: { openApp(path: string, name?: string): void; openSettings(section?: string): void },
): boolean {
  const match = findAppByName(liveControlApps(apps), query);
  if (!match) return false;
  // Settings is a panel of the desktop, not an app window.
  if (match.path === "__settings__") open.openSettings();
  else if (match.path === "__plugins__") open.openSettings("integrations");
  else open.openApp(match.path, match.name);
  return true;
}
