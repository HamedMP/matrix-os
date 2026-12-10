"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import { coreMcpOperations } from "@matrix-os/contracts/public-api";
import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { createMcpControlsClient, fetchMcpControlsTransport, McpServerStatus, useMcpControls, useMcpEditRequest } from "@matrix-os/ui/mcp-settings";
import { getGatewayUrl } from "@/lib/gateway";
import { getShellMatrixClient, useStudioFlag } from "@/lib/matrix-client";

const CORE_TOOL_COUNT = coreMcpOperations().length;

/**
 * Core MCP and connected-server status with Retry on Web (spec 2773 A5); the same component as Electron. WS-2 3g.19:
 * diagnostics on list/retry, built-in switches and Turn off on the selected computer's gateway.
 */
export function McpStatusPanel() {
  const enabled = useStudioFlag("studio_v2_api");
  const [servers, setServers] = useState<McpServerSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const controls = useMemo(() => createMcpControlsClient(fetchMcpControlsTransport(getGatewayUrl())), []);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    getShellMatrixClient().mcp.servers.list({ includeDiagnostics: true }).then(
      (list) => { if (current) { setServers(list.items); setError(null); } },
      (err: unknown) => { if (current) setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown")); },
    );
    return () => { current = false; };
  }, [enabled, generation]);

  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const { builtins, onTurnOff } = useMcpControls(enabled ? controls : null, refresh);
  const edit = useMcpEditRequest();
  const onRetry = useCallback(async (serverId: string) =>
    (await getShellMatrixClient().mcp.servers.retry({ serverId, includeDiagnostics: true })).server, []);

  if (!enabled) return null;
  return <McpServerStatus coreToolCount={CORE_TOOL_COUNT} servers={servers} error={error} onRetry={onRetry}
    builtins={builtins} onTurnOff={onTurnOff} onEditConfig={edit?.open} />;
}
