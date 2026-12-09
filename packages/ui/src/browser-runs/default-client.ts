import { useSyncExternalStore } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createBrowserRunsFixtureClient } from "./fixture-client.js";

/** WS-9 sub-flag for agent browser use (spec 2787 browser-use.md). Every entry hides while it is off. */
export const BROWSER_RUNS_FLAG = "browser_agent_runs";
export const BROWSER_RUNS_BUILTIN_PATH = "__browser-runs__";
export const BROWSER_RUNS_TITLE = "Browser runs";

const MAX_LISTENERS = 64;
let bound: BrowserRunsClient | null = null;
let fixture: BrowserRunsClient | null = null;
/** Moves on every bind and unbind, so mounted surfaces remount and reload from the new client. */
let version = 0;
const listeners = new Set<() => void>();

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/**
 * Hosts bind the transport-backed client (`browserRunsClientFor(matrixClient)`) once they have a signed-in
 * Matrix client. Returns an unbind for sign-out or a computer switch.
 */
export function bindBrowserRunsClient(client: BrowserRunsClient): () => void {
  bound = client;
  changed();
  return () => {
    if (bound !== client) return;
    bound = null;
    changed();
  };
}

/**
 * The client every host surface shares: the bound gateway client, or the in-memory fixture before a host
 * binds one (tests, galleries, signed-out previews).
 */
export function browserRunsClient(): BrowserRunsClient {
  if (bound) return bound;
  fixture ??= createBrowserRunsFixtureClient({ latencyMs: 120 });
  return fixture;
}

/** The shared client and a version that changes when a host binds or unbinds; key surfaces by it. */
export function useBrowserRunsClient(): { client: BrowserRunsClient; version: number } {
  const current = useSyncExternalStore(
    (listener) => {
      if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => version,
    () => 0,
  );
  return { client: browserRunsClient(), version: current };
}

export function browserRunsTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: BROWSER_RUNS_BUILTIN_PATH };
}
