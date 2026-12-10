"use client";

import { createStudioConnectorsSource, fetchMcpControlsTransport, type StudioConnectorsSource } from "@matrix-os/ui/mcp-settings";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { getGatewayUrl } from "@/lib/gateway";

let source: StudioConnectorsSource | null = null;

/**
 * The master chat's connector source (WS-2): MCP Settings' own reads, through this document's session client and
 * its gateway. One per document, like the session client it reads through.
 */
export function webStudioConnectorsSource(): StudioConnectorsSource {
  source ??= createStudioConnectorsSource(getShellMatrixClient(), fetchMcpControlsTransport(getGatewayUrl()));
  return source;
}
