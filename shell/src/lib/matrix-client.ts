"use client";

import { useEffect, useSyncExternalStore } from "react";
import { createMatrixClient, type MatrixClient } from "@matrix-os/client";
import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import { getGatewayUrl } from "./gateway";

/** This SDK slot refers to the signed-in document’s gateway, including its explicit runtime route. */
export const SHELL_DOCUMENT_SLOT = "current";

/**
 * The shell's one `@matrix-os/client` (spec 2773 S1): same-origin session to
 * the gateway that served this page. Created on first use in the browser.
 */
let client: MatrixClient | null = null;
export function getShellMatrixClient(): MatrixClient {
  client ??= createMatrixClient({
    platformUrl: "", gatewayUrl: getGatewayUrl(), localSlot: SHELL_DOCUMENT_SLOT, auth: { kind: "session" },
  });
  return client;
}

const FLAGS_REFRESH_MS = 60_000;
let lastRefresh = Number.NEGATIVE_INFINITY;

/** A Studio v2 flag from `system.describe`; off until the first answer (fail closed). */
export function useStudioFlag(flag: StudioV2Flag): boolean {
  const flags = getShellMatrixClient().flags;
  const value = useSyncExternalStore(flags.subscribe, () => flags.get(flag), () => false);
  useEffect(() => {
    if (Date.now() - lastRefresh < FLAGS_REFRESH_MS) return;
    lastRefresh = Date.now();
    void flags.refresh();
  }, [flags]);
  return value;
}
