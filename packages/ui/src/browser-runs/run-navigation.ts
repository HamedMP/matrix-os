import { useSyncExternalStore } from "react";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { studioHost } from "../studio/registry/studio-host.js";
import { BROWSER_RUNS_TITLE, browserRunsTabRef } from "./default-client.js";
import { focusBrowserRun, requestBrowserUrl } from "./run-focus.js";

/** Where the Browser (WS-9) lives as a built-in: Studio tab or Web Desktop window. */
export const BROWSER_BUILTIN_PATH = "__browser__";
/** Studio built-in params accept a safe slug (`StudioBuiltinParamsSchema`). */
const RUN_PARAM = /^[a-z0-9][a-z0-9_-]{0,79}$/;

/**
 * How a host takes the owner to a run. Each host binds what it can actually open; a missing route hides
 * the action instead of queueing it silently.
 */
export interface BrowserRunNavigation {
  /** Watch / Steps: show the run and its steps. */
  watch?: (run: BrowserRun) => void;
  /** Open in Browser (84.6): promote a finished run's page to a Browser tab on its computer. */
  openInBrowser?: (url: string, run: BrowserRun) => void;
  /** Settings › Browser. */
  openSettings?: () => void;
  /**
   * Opens the window the run drives, so the owner can act in it after Take control. Absent where the
   * host cannot show the agent's window (Electron until WS-9 streams the Agents profile there).
   */
  openRunWindow?: (run: BrowserRun) => void;
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch (error: unknown) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

/** Studio's routes; bound by `useStudioBrowserRuns` while Studio is mounted. */
export const studioBrowserRunNavigation: BrowserRunNavigation = {
  watch: (run) => {
    focusBrowserRun(run.runId);
    studioHost.host.openTab(browserRunsTabRef(run.computerId), { title: BROWSER_RUNS_TITLE });
  },
  openInBrowser: (url, run) => {
    if (!isHttpUrl(url)) return;
    requestBrowserUrl(url, run.computerId);
    studioHost.host.openTab({ kind: "builtin", computerId: run.computerId, path: BROWSER_BUILTIN_PATH }, { title: "Browser" });
  },
  openSettings: () => studioHost.host.openSettings("browser"),
  openRunWindow: (run) => {
    // The Browser (WS-9) shows the run that drives its window on this computer; the run is also published
    // and named in the tab so it can pick this exact one.
    focusBrowserRun(run.runId);
    const params = RUN_PARAM.test(run.runId) ? { params: { runId: run.runId } } : {};
    studioHost.host.openTab({ kind: "builtin", computerId: run.computerId, path: BROWSER_BUILTIN_PATH, ...params }, { title: "Browser" });
  },
};

const MAX_BINDINGS = 16;
const MAX_LISTENERS = 64;
const bindings: BrowserRunNavigation[] = [];
const listeners = new Set<() => void>();
/** How many mounted Browsers can show an agent's window (WS-9 declares it once it follows runs). */
let runWindowDeclarations = 0;

/** Until a Browser can show the agent's window, Take control would be a dead end: no run window route. */
function gated(navigation: BrowserRunNavigation): BrowserRunNavigation {
  if (runWindowDeclarations > 0 || !navigation.openRunWindow) return navigation;
  return {
    ...(navigation.watch ? { watch: navigation.watch } : {}),
    ...(navigation.openInBrowser ? { openInBrowser: navigation.openInBrowser } : {}),
    ...(navigation.openSettings ? { openSettings: navigation.openSettings } : {}),
  };
}

/** No host bound (Web Mobile, a Chat outside any shell): no routes, so Watch, Steps and Settings hide. */
const NO_ROUTES: BrowserRunNavigation = {};

let current: BrowserRunNavigation = NO_ROUTES;

function settle(): void {
  current = gated(bindings.at(-1) ?? NO_ROUTES);
  for (const listener of listeners) listener();
}

/**
 * The Browser (WS-9) calls this while it can show the window an agent run drives (it follows
 * `focusBrowserRun` / the tab's `runId`). Only then do hosts offer Take control. Returns the release.
 */
export function declareBrowserRunWindow(): () => void {
  runWindowDeclarations += 1;
  settle();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    runWindowDeclarations -= 1;
    settle();
  };
}

/** A host (Studio, Web Desktop, Electron) binds its routes while mounted; returns the release. */
export function bindBrowserRunNavigation(navigation: BrowserRunNavigation): () => void {
  if (bindings.length >= MAX_BINDINGS) bindings.shift();
  bindings.push(navigation);
  settle();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const at = bindings.lastIndexOf(navigation);
    if (at !== -1) bindings.splice(at, 1);
    settle();
  };
}

export function useBrowserRunNavigation(): BrowserRunNavigation {
  return useSyncExternalStore(
    (listener) => {
      if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => current,
    () => current,
  );
}
