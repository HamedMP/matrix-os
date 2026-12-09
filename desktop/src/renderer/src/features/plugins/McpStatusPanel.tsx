import { useCallback, useEffect, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import { coreMcpOperations } from "@matrix-os/contracts/public-api";
import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { McpServerStatus } from "@matrix-os/ui/mcp-settings";
import { useConnection } from "../../stores/connection";
import { matrixClientFor, useDesktopStudioFlag } from "../../lib/matrix-client";

const CORE_TOOL_COUNT = coreMcpOperations().length;

/** Core MCP and connected-server status with Retry on Electron Desktop (spec 2773 A5); the same component as Web. */
export function McpStatusPanel() {
  const api = useConnection((state) => state.api);
  const enabled = useDesktopStudioFlag("studio_v2_api");
  const [servers, setServers] = useState<McpServerSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A different computer: drop the previous one's rows before loading.
  const [seenApi, setSeenApi] = useState(api);
  if (seenApi !== api) { setSeenApi(api); setServers(null); setError(null); }

  useEffect(() => {
    if (!api || !enabled) return;
    let current = true;
    matrixClientFor(api).mcp.servers.list({}).then(
      (list) => { if (current) { setServers(list.items); setError(null); } },
      (err: unknown) => { if (current) setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown")); },
    );
    return () => { current = false; };
  }, [api, enabled]);

  const onRetry = useCallback(async (serverId: string) => {
    if (!api) throw new Error("offline");
    return (await matrixClientFor(api).mcp.servers.retry({ serverId })).server;
  }, [api]);

  if (!enabled) return null;
  return <McpServerStatus coreToolCount={api ? CORE_TOOL_COUNT : null} servers={servers} error={error} onRetry={onRetry} />;
}
