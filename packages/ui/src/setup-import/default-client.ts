import { MatrixClientError, type GatewayNamespaces, type SetupImportClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createSetupImportFixtureClient } from "./fixture-client.js";

/** Spec 2798 setup import flag (frames 87.5-87.8). */
export const SETUP_IMPORT_FLAG = "studio_v2_setup_import";
export const SETUP_IMPORT_BUILTIN_PATH = "__setup-import__";
export const SETUP_IMPORT_TITLE = "Bring your setup";

/** `client.setupImport` (or `client.computer(slot).setupImport`) from `@matrix-os/client`. */
export type SetupImportNamespace = GatewayNamespaces["setupImport"];

/** Adapts the generated `setupImport.*` operations to the section's client shape. */
export function setupImportClientFrom(ns: SetupImportNamespace): SetupImportClient {
  return {
    targets: async (options) => (await ns.targets({}, options)).items,
    scan: (input, options) => ns.scan(input, options),
    runs: {
      create: (input, options) => ns.runs.create(input, options),
      get: (input, options) => ns.runs.get(input, options),
      apply: (input, options) => ns.runs.apply(input, options),
      undoItem: (input, options) => ns.runs.undoItem(input, options),
      control: (input, options) => ns.runs.control(input, options),
      welcomeReport: (input, options) => ns.runs.welcomeReport(input, options),
    },
  };
}

const unavailable = () => Promise.reject(new MatrixClientError("unavailable"));
/** While the host has no connection yet: every call fails as unavailable (never fixture data). */
const DISCONNECTED: SetupImportClient = {
  targets: unavailable, scan: unavailable,
  runs: { create: unavailable, get: unavailable, apply: unavailable, undoItem: unavailable, control: unavailable, welcomeReport: unavailable },
};

let source: (() => SetupImportNamespace | null) | null = null;
let cached: { ns: SetupImportNamespace; client: SetupImportClient } | null = null;
let fixture: SetupImportClient | null = null;

/** The host binds its gateway client once at registration; the namespace is read on each call. */
export function bindSetupImportClient(next: (() => SetupImportNamespace | null) | null): void {
  source = next;
  cached = null;
}

/** The bound gateway client, stable while its connection is; the fixture only when no host bound one. */
export function setupImportClient(): SetupImportClient {
  if (!source) return (fixture ??= createSetupImportFixtureClient({ latencyMs: 120 }));
  const ns = source();
  if (!ns) return DISCONNECTED;
  if (cached?.ns !== ns) cached = { ns, client: setupImportClientFrom(ns) };
  return cached.client;
}

export function setupImportTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: SETUP_IMPORT_BUILTIN_PATH };
}
