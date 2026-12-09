import type { SetupImportClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createSetupImportFixtureClient } from "./fixture-client.js";

/** Spec 2798 setup import flag (WS-16 frames 87.5-87.8). */
export const SETUP_IMPORT_FLAG = "studio_v2_setup_import";
export const SETUP_IMPORT_BUILTIN_PATH = "__setup-import__";
export const SETUP_IMPORT_TITLE = "Bring your setup";

let defaultClient: SetupImportClient | null = null;

// swarm-stub: replace with `client.setupImport.*` when the gateway setup-import routes land.
export function setupImportClient(): SetupImportClient {
  defaultClient ??= createSetupImportFixtureClient({ latencyMs: 120 });
  return defaultClient;
}

export function setupImportTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: SETUP_IMPORT_BUILTIN_PATH };
}
