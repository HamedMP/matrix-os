import { useSyncExternalStore } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createBrowserRunsFixtureClient } from "./fixture-client.js";

/** WS-9 sub-flag for agent browser use (spec 2787 browser-use.md). Every entry hides while it is off. */
export const BROWSER_RUNS_FLAG = "browser_agent_runs";
export const BROWSER_RUNS_BUILTIN_PATH = "__browser-runs__";
export const BROWSER_RUNS_TITLE = "Browser runs";

const MAX_LISTENERS = 64;
const MAX_BINDINGS = 64;
/** Active bindings, newest last: a Chat that unmounts drops only its own, so the host's stays bound. */
const bindings: BrowserRunsClient[] = [];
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
  if (bindings.length >= MAX_BINDINGS) bindings.shift();
  bindings.push(client);
  settle();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const at = bindings.lastIndexOf(client);
    if (at !== -1) bindings.splice(at, 1);
    settle();
  };
}

function settle(): void {
  const next = bindings.at(-1) ?? null;
  if (next === bound) return;
  bound = next;
  changed();
}

/**
 * Galleries and tests only: the bound client, else the in-memory fixture. Product surfaces use
 * `useBrowserRunsClient`, which never returns the fixture.
 */
export function browserRunsClient(): BrowserRunsClient {
  if (bound) return bound;
  fixture ??= createBrowserRunsFixtureClient({ latencyMs: 120 });
  return fixture;
}

/** The host-bound gateway client, or null before a host binds one (never the fixture). */
export function boundBrowserRunsClient(): BrowserRunsClient | null {
  return bound;
}

/**
 * The bound gateway client (null while connecting or signed out, never the fixture) and a version that
 * changes when a host binds or unbinds; key surfaces by it.
 */
export function useBrowserRunsClient(): { client: BrowserRunsClient | null; version: number } {
  const current = useSyncExternalStore(
    (listener) => {
      if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => version,
    () => 0,
  );
  return { client: bound, version: current };
}

export function browserRunsTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: BROWSER_RUNS_BUILTIN_PATH };
}
