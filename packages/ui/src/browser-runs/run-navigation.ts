import { useSyncExternalStore } from "react";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { studioHost } from "../studio/registry/studio-host.js";
import { BROWSER_RUNS_TITLE, browserRunsTabRef } from "./default-client.js";
import { focusBrowserRun } from "./run-focus.js";

/** Where the Browser (WS-9) lives as a built-in: Studio tab or Web Desktop window. */
export const BROWSER_BUILTIN_PATH = "__browser__";

/**
 * How a host takes the owner to a run. Each host binds what it can actually open; a missing route hides
 * the action instead of queueing it silently.
 */
export interface BrowserRunNavigation {
  /** Watch / Steps: show the run and its steps. */
  watch?: (run: BrowserRun) => void;
  /** Settings › Browser. */
  openSettings?: () => void;
  /**
   * Opens the window the run drives, so the owner can act in it after Take control. Absent where the
   * host cannot show the agent's window (Electron until WS-9 streams the Agents profile there).
   */
  openRunWindow?: (run: BrowserRun) => void;
}

/** Studio (Web): the host is bound while Studio is mounted. */
export const studioBrowserRunNavigation: BrowserRunNavigation = {
  watch: (run) => {
    focusBrowserRun(run.runId);
    studioHost.host.openTab(browserRunsTabRef(run.computerId), { title: BROWSER_RUNS_TITLE });
  },
  openSettings: () => studioHost.host.openSettings("browser"),
  openRunWindow: (run) => studioHost.host.openTab({ kind: "builtin", computerId: run.computerId, path: BROWSER_BUILTIN_PATH }, { title: "Browser" }),
};

const MAX_BINDINGS = 16;
const MAX_LISTENERS = 64;
const bindings: BrowserRunNavigation[] = [];
const listeners = new Set<() => void>();
let current: BrowserRunNavigation = studioBrowserRunNavigation;

function settle(): void {
  current = bindings.at(-1) ?? studioBrowserRunNavigation;
  for (const listener of listeners) listener();
}

/** A host (Web Desktop, Electron) binds its routes while mounted; returns the release. */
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
    () => studioBrowserRunNavigation,
  );
}
