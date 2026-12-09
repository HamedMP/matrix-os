import { useEffect } from "react";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { browserRunsEnabled } from "./flags.js";
import { bindBrowserRunNavigation, studioBrowserRunNavigation, type BrowserRunNavigation } from "./run-navigation.js";
import { registerBrowserRunsStudio } from "./studio-registration.js";

/**
 * Called by the mounted Studio root (Web and Electron). Registers the Agent browser tab, the Browser runs
 * surface, the ⌘K entry and Settings › Browser only while `studio_v2`, `studio_v2_ws9` and
 * `browser_agent_runs` are all on (registry entries carry a single flag), and binds Studio's routes for
 * Watch, Settings and the run window while Studio is mounted.
 */
export function useStudioBrowserRuns(
  host: StudioHost, isFlagOn: (flag: string) => boolean, navigation: BrowserRunNavigation = studioBrowserRunNavigation,
): void {
  const enabled = browserRunsEnabled(isFlagOn);
  useEffect(() => (enabled ? registerBrowserRunsStudio(host) : undefined), [enabled, host]);
  useEffect(() => bindBrowserRunNavigation(navigation), [navigation]);
}
