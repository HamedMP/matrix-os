"use client";

import { useCallback, useEffect, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import { coreMcpOperations } from "@matrix-os/contracts/public-api";
import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { McpServerStatus } from "@matrix-os/ui/mcp-settings";
import { getShellMatrixClient, useStudioFlag } from "@/lib/matrix-client";

const CORE_TOOL_COUNT = coreMcpOperations().length;

/** Core MCP and connected-server status with Retry on Web (spec 2773 A5); the same component as Electron. */
export function McpStatusPanel() {
  const enabled = useStudioFlag("studio_v2_api");
  const [servers, setServers] = useState<McpServerSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    getShellMatrixClient().mcp.servers.list({}).then(
      (list) => { if (current) { setServers(list.items); setError(null); } },
      (err: unknown) => { if (current) setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown")); },
    );
    return () => { current = false; };
  }, [enabled]);

  const onRetry = useCallback(async (serverId: string) => (await getShellMatrixClient().mcp.servers.retry({ serverId })).server, []);

  if (!enabled) return null;
  return <McpServerStatus coreToolCount={CORE_TOOL_COUNT} servers={servers} error={error} onRetry={onRetry} />;
}
