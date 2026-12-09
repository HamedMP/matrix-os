"use client";

import { browserRunsClientFor } from "@matrix-os/client";
import { bindBrowserRunsClient } from "@matrix-os/ui/browser-runs";
import { getShellMatrixClient } from "@/lib/matrix-client";

let bound = false;

/**
 * Binds agent browser use to the gateway that served this page (same-origin session, `browser.*`
 * operations). Idempotent; a no-op during server rendering.
 */
export function bindShellBrowserRuns(): void {
  if (bound || typeof window === "undefined") return;
  bound = true;
  // MatrixClient.call goes to the gateway that served this page (the computer the user is on).
  bindBrowserRunsClient(browserRunsClientFor(getShellMatrixClient()));
}
