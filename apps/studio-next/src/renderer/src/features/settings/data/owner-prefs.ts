import {
  CliPreferencesSchema, ComputerDefaultsSchema, KeybindingsPreferencesSchema, McpApprovalsPreferencesSchema,
} from "@matrix-os/contracts/lifecycle";
import { useEffect } from "react";
import { create } from "zustand";
import type { z } from "zod/v4";
import { notify } from "@/platform/notifications";
import { request, SettingsRequestError } from "./api";
import { useLocalPrefs, type LocalPrefs } from "./local-prefs";

/**
 * Owner Studio preferences on the Main computer (`/api/studio/{cli,mcp-approvals,keybindings,computer-defaults}`,
 * revisioned; 409 on a stale field). The device-local prefs store stays the cache the pages read, so a
 * page paints at once; this module pulls the owner record into it and pushes changes back.
 *
 * When Main doesn't serve a route to this sign-in (404/403/503: older gateways, dev doors whose bearer
 * isn't an interactive owner session), the setting keeps working on this device ("device" mode) and the
 * page says so in an "i" tip.
 */
export type OwnerResource = "cli" | "mcp-approvals" | "keybindings" | "computer-defaults";
export type OwnerMode = "loading" | "owner" | "device";

type Prefs = Omit<LocalPrefs, "set">;
type PrefsPatch = Partial<Prefs>;

const PATH: Record<OwnerResource, string> = {
  cli: "/api/studio/cli",
  "mcp-approvals": "/api/studio/mcp-approvals",
  keybindings: "/api/studio/keybindings",
  "computer-defaults": "/api/studio/computer-defaults",
};

const SCHEMA: Record<OwnerResource, z.ZodType<{ revision: number }>> = {
  cli: CliPreferencesSchema,
  "mcp-approvals": McpApprovalsPreferencesSchema,
  keybindings: KeybindingsPreferencesSchema,
  "computer-defaults": ComputerDefaultsSchema,
};

/**
 * Server snapshot -> the local fields it owns. Computer defaults: Main names a non-Main default by a
 * compute-node uuid that the computer list doesn't carry, so "start on" stays this device's pick and
 * only "Keep agents running" follows the owner record.
 */
export function toLocal(resource: OwnerResource, snapshot: Record<string, unknown>): PrefsPatch {
  switch (resource) {
    case "cli":
      return { cliOpenLinks: Boolean(snapshot.openLinks), cliShellIntegration: Boolean(snapshot.shellIntegration) };
    case "mcp-approvals":
      return { mcpAskWrites: Boolean(snapshot.askWrites), mcpAutoReadOnly: Boolean(snapshot.autoReadOnly), mcpCoordinators: Boolean(snapshot.coordinators) };
    case "keybindings":
      return { shortcuts: { ...(snapshot.overrides as Record<string, string>) } };
    case "computer-defaults":
      return { keepAgentsRunning: Boolean(snapshot.keepAgentsRunning) };
  }
}

/** Local change -> the body the route takes (`changes` for the field resources, a full record for computer defaults). */
export function toChanges(resource: OwnerResource, patch: PrefsPatch, server: Record<string, unknown> | null): Record<string, unknown> | null {
  switch (resource) {
    case "cli": {
      const changes: Record<string, boolean> = {};
      if (patch.cliOpenLinks !== undefined) changes.openLinks = patch.cliOpenLinks;
      if (patch.cliShellIntegration !== undefined) changes.shellIntegration = patch.cliShellIntegration;
      return Object.keys(changes).length ? changes : null;
    }
    case "mcp-approvals": {
      const changes: Record<string, boolean> = {};
      if (patch.mcpAskWrites !== undefined) changes.askWrites = patch.mcpAskWrites;
      if (patch.mcpAutoReadOnly !== undefined) changes.autoReadOnly = patch.mcpAutoReadOnly;
      if (patch.mcpCoordinators !== undefined) changes.coordinators = patch.mcpCoordinators;
      return Object.keys(changes).length ? changes : null;
    }
    case "keybindings":
      return null; // keybindings send per-command diffs: see keybindingChanges
    case "computer-defaults": {
      // "Start on" a non-Main computer stays on this device (no uuid to send); picking Main again is sent.
      const toMain = patch.defaultComputer === "primary" && server?.defaultComputer !== "primary";
      if (patch.keepAgentsRunning === undefined && !toMain) return null;
      return {
        defaultComputer: toMain ? "primary" : typeof server?.defaultComputer === "string" ? server.defaultComputer : "primary",
        keepAgentsRunning: patch.keepAgentsRunning ?? Boolean(server?.keepAgentsRunning ?? true),
      };
    }
  }
}

/** Per-command diff between two override maps: changed keys as their chord, removed ones as null (reset). */
export function keybindingChanges(before: Record<string, string>, after: Record<string, string>): Record<string, string | null> {
  const changes: Record<string, string | null> = {};
  for (const [id, keys] of Object.entries(after)) if (before[id] !== keys && COMMAND_ID.test(id)) changes[id] = keys;
  for (const id of Object.keys(before)) if (!Object.hasOwn(after, id) && COMMAND_ID.test(id)) changes[id] = null;
  return changes;
}

/** The ids the keybindings route accepts (contracts studio-preferences); others stay on this device. */
const COMMAND_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;

interface SyncState {
  mode: Record<OwnerResource, OwnerMode>;
  snapshot: Partial<Record<OwnerResource, Record<string, unknown> & { revision: number }>>;
}

export const useOwnerPrefSync = create<SyncState>(() => ({
  mode: { cli: "loading", "mcp-approvals": "loading", keybindings: "loading", "computer-defaults": "loading" },
  snapshot: {},
}));

const inflight = new Map<OwnerResource, Promise<void>>();

function setMode(resource: OwnerResource, mode: OwnerMode, snapshot?: Record<string, unknown> & { revision: number }): void {
  const state = useOwnerPrefSync.getState();
  useOwnerPrefSync.setState({
    mode: { ...state.mode, [resource]: mode },
    snapshot: snapshot ? { ...state.snapshot, [resource]: snapshot } : state.snapshot,
  });
}

/** The route doesn't serve this sign-in (or this computer): keep the setting on this device. A timeout or 5xx blip is retried on next pull. */
function isDeviceOnly(error: unknown): boolean {
  return error instanceof SettingsRequestError && [401, 403, 404, 405, 501, 503].includes(error.status);
}

/** Reads the owner record into the local cache. Safe to call often: one request per resource at a time. */
export function pullOwnerPref(resource: OwnerResource): Promise<void> {
  const pending = inflight.get(resource);
  if (pending) return pending;
  const run = (async () => {
    try {
      const snapshot = await request(PATH[resource], SCHEMA[resource], { timeoutMs: 10_000 }) as Record<string, unknown> & { revision: number };
      const prefs = useLocalPrefs.getState();
      const patch = toLocal(resource, snapshot);
      for (const [key, value] of Object.entries(patch)) prefs.set(key as keyof Prefs, value as never);
      setMode(resource, "owner", snapshot);
    } catch (error: unknown) {
      if (!isDeviceOnly(error)) console.warn("[settings] owner preference read failed", resource, error instanceof Error ? error.message : typeof error);
      if (useOwnerPrefSync.getState().mode[resource] !== "owner") setMode(resource, "device");
    } finally {
      inflight.delete(resource);
    }
  })();
  inflight.set(resource, run);
  return run;
}

/**
 * Applies a change on this device at once, then saves it to the owner record. A failed save puts the
 * old value back and says so; a 409 (changed on another device) shows the newer value.
 */
export async function saveOwnerPref(resource: OwnerResource, patch: PrefsPatch): Promise<void> {
  const prefs = useLocalPrefs.getState();
  const before: PrefsPatch = {};
  for (const key of Object.keys(patch) as (keyof Prefs)[]) (before as Record<string, unknown>)[key] = prefs[key];
  for (const [key, value] of Object.entries(patch)) prefs.set(key as keyof Prefs, value as never);

  const sync = useOwnerPrefSync.getState();
  const server = sync.snapshot[resource] ?? null;
  if (sync.mode[resource] !== "owner" || !server) return;

  const changes = resource === "keybindings"
    ? keybindingChanges((before.shortcuts ?? {}) as Record<string, string>, (patch.shortcuts ?? {}) as Record<string, string>)
    : toChanges(resource, patch, server);
  if (!changes || Object.keys(changes).length === 0) return;
  const body = resource === "computer-defaults" ? { ...changes, baseRevision: server.revision } : { baseRevision: server.revision, changes };
  try {
    const next = await request(PATH[resource], SCHEMA[resource], { method: "PUT", body, timeoutMs: 10_000 }) as Record<string, unknown> & { revision: number };
    setMode(resource, "owner", next);
  } catch (error: unknown) {
    if (error instanceof SettingsRequestError && error.status === 409) {
      await pullOwnerPref(resource);
      notify({ id: `owner-pref-${resource}`, tone: "info", title: "Changed on another device", body: "Showing the newest setting. Change it again if you need to." });
      return;
    }
    const current = useLocalPrefs.getState();
    for (const [key, value] of Object.entries(before)) current.set(key as keyof Prefs, value as never);
    console.warn("[settings] owner preference save failed", resource, error instanceof Error ? error.message : typeof error);
    notify({ id: `owner-pref-${resource}`, tone: "error", title: "Couldn't save the setting", body: "Your Main computer didn't answer. Try again in a moment." });
  }
}

/** Pulls these owner records when a page opens and when the window regains focus. Returns each one's mode. */
export function useOwnerPrefs(...resources: OwnerResource[]): Record<OwnerResource, OwnerMode> {
  const key = resources.join(",");
  useEffect(() => {
    const ids = key.split(",") as OwnerResource[];
    const pull = () => { for (const id of ids) void pullOwnerPref(id); };
    pull();
    window.addEventListener("focus", pull);
    return () => window.removeEventListener("focus", pull);
  }, [key]);
  return useOwnerPrefSync((state) => state.mode);
}

export const DEVICE_ONLY_TIP = "Your Main computer doesn't keep this for your sign-in yet, so it's saved on this device only.";

/** Reset between tests. */
export function resetOwnerPrefSync(): void {
  inflight.clear();
  useOwnerPrefSync.setState({ mode: { cli: "loading", "mcp-approvals": "loading", keybindings: "loading", "computer-defaults": "loading" }, snapshot: {} });
}
