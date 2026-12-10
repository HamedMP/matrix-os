import { useEffect } from "react";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { browserRunsEnabled } from "./flags.js";
import { bindBrowserRunNavigation, declareBrowserRunWindow, studioBrowserRunNavigation, type BrowserRunNavigation } from "./run-navigation.js";
import { registerBrowserRunsStudio } from "./studio-registration.js";

/** What the registration needs from a renderer's registry flag lookup (non-React). */
export interface BrowserRunsFlagSource {
  isFlagOn(flag: string): boolean;
  subscribe(listener: () => void): () => void;
}

/**
 * Called once per renderer at registration time (Web, Electron). Keeps the Agent browser tab, Browser runs
 * surface, ⌘K entry and Settings › Browser registered exactly while `studio_v2`, `studio_v2_ws9` and
 * `browser_agent_runs` are all on (registry entries carry a single flag), whichever view is showing, so
 * Settings › Browser stays reachable outside Studio. Returns the dispose.
 */
export function registerBrowserRunsStudioWhenEnabled(host: StudioHost, flags: BrowserRunsFlagSource): () => void {
  let remove: (() => void) | null = null;
  const sync = () => {
    const enabled = browserRunsEnabled((flag) => flags.isFlagOn(flag));
    if (enabled && !remove) remove = registerBrowserRunsStudio(host);
    else if (!enabled && remove) {
      remove();
      remove = null;
    }
  };
  sync();
  const unsubscribe = flags.subscribe(sync);
  return () => {
    unsubscribe();
    remove?.();
    remove = null;
  };
}

/**
 * Called by the mounted Web Studio root: binds Studio's routes for Watch, Settings and the run window while
 * Studio is mounted (Web Desktop and Canvas bind their own; Electron binds once per renderer).
 */
export function useStudioBrowserRuns(navigation: BrowserRunNavigation = studioBrowserRunNavigation): void {
  useEffect(() => {
    const release = bindBrowserRunNavigation(navigation);
    // Studio's run-window route opens a Browser tab on the run (which follows it), so Studio is a run window
    // while mounted: Take control needn't wait for a Browser tab to be open already (WS-9, like Web Desktop).
    const releaseWindow = navigation.openRunWindow ? declareBrowserRunWindow() : null;
    return () => { releaseWindow?.(); release(); };
  }, [navigation]);
}
