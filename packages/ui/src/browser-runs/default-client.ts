import type { BrowserRunsClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createBrowserRunsFixtureClient } from "./fixture-client.js";

/** WS-9 sub-flag for agent browser use (spec 2787 browser-use.md). Every entry hides while it is off. */
export const BROWSER_RUNS_FLAG = "browser_agent_runs";
export const BROWSER_RUNS_BUILTIN_PATH = "__browser-runs__";
export const BROWSER_RUNS_TITLE = "Browser runs";

let bound: BrowserRunsClient | null = null;
let fixture: BrowserRunsClient | null = null;

/**
 * Hosts bind the transport-backed client (`browserRunsClientFor(matrixClient.computer(slot))`) once they
 * have a signed-in Matrix client. Returns an unbind for sign-out or a computer switch.
 */
export function bindBrowserRunsClient(client: BrowserRunsClient): () => void {
  bound = client;
  return () => {
    if (bound === client) bound = null;
  };
}

/**
 * The client every host surface shares: the bound gateway client, or the in-memory fixture before a host
 * binds one (tests, Storybook-style galleries, signed-out previews).
 */
export function browserRunsClient(): BrowserRunsClient {
  if (bound) return bound;
  fixture ??= createBrowserRunsFixtureClient({ latencyMs: 120 });
  return fixture;
}

export function browserRunsTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: BROWSER_RUNS_BUILTIN_PATH };
}
