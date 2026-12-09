import type { BrowserRunsClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createBrowserRunsFixtureClient } from "./fixture-client.js";

/** WS-9 sub-flag for agent browser use (spec 2787 browser-use.md). Every entry hides while it is off. */
export const BROWSER_RUNS_FLAG = "browser_agent_runs";
export const BROWSER_RUNS_BUILTIN_PATH = "__browser-runs__";
export const BROWSER_RUNS_TITLE = "Browser runs";

let defaultClient: BrowserRunsClient | null = null;

/**
 * The client every host surface shares. Until the backend layer binds `client.computer(slot).browser.runs`,
 * this is the in-memory fixture.
 */
// swarm-stub: replace with the transport-backed BrowserRunsClient when the browser-runs gateway routes land.
export function browserRunsClient(): BrowserRunsClient {
  defaultClient ??= createBrowserRunsFixtureClient({ latencyMs: 120 });
  return defaultClient;
}

export function browserRunsTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: BROWSER_RUNS_BUILTIN_PATH };
}
