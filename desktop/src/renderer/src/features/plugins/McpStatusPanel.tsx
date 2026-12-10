import { useCallback, useEffect, useMemo, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import { coreMcpOperations } from "@matrix-os/contracts/public-api";
import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import {
  createMcpControlsClient, McpServerConflictError, McpServerStatus, useMcpControls, useMcpEditRequest, type McpControlsTransport,
} from "@matrix-os/ui/mcp-settings";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { matrixClientFor, useDesktopStudioFlag } from "../../lib/matrix-client";

const CORE_TOOL_COUNT = coreMcpOperations().length;

/** The session's ApiClient as the 3g.19 controls transport; a 409 is a stale revision. */
function apiControlsTransport(api: ApiClient): McpControlsTransport {
  const options = { timeoutMs: 10_000, cache: "no-store" as const };
  const conflict = (error: unknown): never => {
    if (error instanceof AppError && error.httpStatus === 409) throw new McpServerConflictError();
    throw error;
  };
  return {
    get: (path) => api.get<unknown>(path, options),
    put: (path, body) => api.put<unknown>(path, body, options).catch(conflict),
    patch: (path, body) => api.patch<unknown>(path, body, options).catch(conflict),
  };
}

/**
 * Core MCP and connected-server status with Retry on Electron Desktop (spec 2773 A5); the same component as Web.
 * WS-2 3g.19: diagnostics on list/retry, built-in switches and Turn off on the session's computer.
 */
export function McpStatusPanel() {
  const api = useConnection((state) => state.api);
  const enabled = useDesktopStudioFlag("studio_v2_api");
  const [servers, setServers] = useState<McpServerSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);

  // A different computer: drop the previous one's rows before loading.
  const [seenApi, setSeenApi] = useState(api);
  if (seenApi !== api) { setSeenApi(api); setServers(null); setError(null); }

  useEffect(() => {
    if (!api || !enabled) return;
    let current = true;
    matrixClientFor(api).mcp.servers.list({ includeDiagnostics: true }).then(
      (list) => { if (current) { setServers(list.items); setError(null); } },
      (err: unknown) => { if (current) setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown")); },
    );
    return () => { current = false; };
  }, [api, enabled, generation]);

  const controls = useMemo(() => (api && enabled ? createMcpControlsClient(apiControlsTransport(api)) : null), [api, enabled]);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const { builtins, onTurnOff } = useMcpControls(controls, refresh);
  const edit = useMcpEditRequest();

  const onRetry = useCallback(async (serverId: string) => {
    if (!api) throw new Error("offline");
    return (await matrixClientFor(api).mcp.servers.retry({ serverId, includeDiagnostics: true })).server;
  }, [api]);

  if (!enabled) return null;
  return <McpServerStatus coreToolCount={api ? CORE_TOOL_COUNT : null} servers={servers} error={error} onRetry={onRetry}
    builtins={builtins} onTurnOff={onTurnOff} onEditConfig={edit?.open} />;
}
