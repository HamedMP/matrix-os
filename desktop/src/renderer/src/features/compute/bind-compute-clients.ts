import { bindComputeNodesClient, bindComputeNodesPlatform, ComputePlatformHttpError, type ComputePlatformTransport } from "@matrix-os/ui/compute-onboarding";
import { bindSetupImportClient } from "@matrix-os/ui/setup-import";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { matrixClientFor } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration } from "../../stores/runtime-generation";

const MAX_PLATFORM_BYTES = 256 * 1024;
const transports = new WeakMap<ApiClient, ComputePlatformTransport>();

/** The platform's owner routes, account-scoped: always the primary runtime's platform host, never a selected computer. */
function platformTransport(api: ApiClient): ComputePlatformTransport {
  const existing = transports.get(api);
  if (existing) return existing;
  const platform = api.forRuntime("primary");
  const created: ComputePlatformTransport = {
    async send(method, path, body, signal) {
      const options = { maxBytes: MAX_PLATFORM_BYTES, signal, cache: "no-store" as const };
      try {
        if (method === "GET") return await platform.get<unknown>(path, options);
        if (method === "POST") return await platform.post<unknown>(path, body, options);
        return await platform.delete<unknown>(path, body, options);
      } catch (error: unknown) {
        if (error instanceof AppError && error.httpStatus !== undefined) throw new ComputePlatformHttpError(error.httpStatus);
        throw error;
      }
    },
  };
  transports.set(api, created);
  return created;
}

/**
 * Spec 2798 on Electron Desktop: Add a computer, pairing and Computers read the platform's owner-bound
 * enrollment and node, which matrix-node pairs with; with no connection every call is unavailable
 * (never fixture data). Setup import stays on the connected computer's `setupImport.*` operations.
 */
bindComputeNodesClient(() => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api).computeNodes : null;
});
bindComputeNodesPlatform(() => {
  const api = useConnection.getState().api;
  return api ? platformTransport(api) : null;
});
bindSetupImportClient(() => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api).setupImport : null;
}, captureRuntimeGeneration);
