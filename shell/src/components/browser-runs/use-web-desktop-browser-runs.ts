"use client";

import { useEffect } from "react";
import { BROWSER_BUILTIN_PATH, BROWSER_RUNS_BUILTIN_PATH, BROWSER_RUNS_TITLE, bindBrowserRunNavigation, focusBrowserRun } from "@matrix-os/ui/browser-runs";

/**
 * Web Desktop and Web Canvas routes for browser use while the desktop is mounted: Watch and Steps open the
 * Browser runs window on the run, Take control opens the Browser window (the Agents profile on this
 * computer). There is no Settings window route here, so the first-use link stays plain text.
 */
export function useWebDesktopBrowserRunNavigation(open: (path: string, name: string) => void): void {
  useEffect(() => bindBrowserRunNavigation({
    watch: (run) => {
      focusBrowserRun(run.runId);
      open(BROWSER_RUNS_BUILTIN_PATH, BROWSER_RUNS_TITLE);
    },
    // The Web Browser shows the run that drives its window on this computer; publish which one first.
    openRunWindow: (run) => {
      focusBrowserRun(run.runId);
      open(BROWSER_BUILTIN_PATH, "Browser");
    },
  }), [open]);
}
