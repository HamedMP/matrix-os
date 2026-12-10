"use client";

import { bindComputeNodesClient, bindComputeNodesPlatform, ComputePlatformHttpError, type ComputePlatformTransport } from "@matrix-os/ui/compute-onboarding";
import { bindSetupImportClient } from "@matrix-os/ui/setup-import";
import { getShellMatrixClient } from "@/lib/matrix-client";

const PLATFORM_TIMEOUT_MS = 10_000;

/** The platform's owner routes are same-origin on the Studio door; the session cookie identifies the owner. */
const webPlatform: ComputePlatformTransport = {
  async send(method, path, body, signal) {
    const timeout = AbortSignal.timeout(PLATFORM_TIMEOUT_MS);
    const response = await fetch(path, {
      method, credentials: "include", cache: "no-store",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new ComputePlatformHttpError(response.status);
    return await response.json();
  },
};

/**
 * Spec 2798 on Web Studio, Web Desktop and Web Canvas: Add a computer, pairing and Computers read the
 * platform's owner-bound enrollment and node, which matrix-node pairs with. Setup import stays on
 * this gateway's `setupImport.*` operations.
 */
bindComputeNodesClient(() => getShellMatrixClient().computeNodes);
bindComputeNodesPlatform(() => webPlatform);
bindSetupImportClient(() => getShellMatrixClient().setupImport);
