import { createStudioConnectorsSource, type StudioConnectorsSource } from "@matrix-os/ui/mcp-settings";
import type { ApiClient } from "../../lib/api";
import { matrixClientFor } from "../../lib/matrix-client";

/**
 * The master chat's connector source (WS-2): MCP Settings' own reads through the signed-in ApiClient. The
 * integrations read is an uncached owner read that keeps the session when the runtime denies it.
 */
export function desktopStudioConnectorsSource(api: ApiClient): StudioConnectorsSource {
  return createStudioConnectorsSource(matrixClientFor(api), {
    get: (path, { signal, maxBytes }) => api.get<unknown>(path, { signal, maxBytes, cache: "no-store", retainSessionOnReadDenial: true }),
  });
}
