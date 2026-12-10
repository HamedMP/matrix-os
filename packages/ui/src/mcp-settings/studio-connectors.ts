import { listActiveGatewayIntegrations, type GatewayIntegrationInventoryTransport, type MatrixClient } from "@matrix-os/client";
import { displayIntegrationName } from "@matrix-os/contracts";
import { remoteMcpCatalogEntry } from "@matrix-os/contracts/remote-mcp-catalog";

export type StudioConnectorScope = "global" | `computer:${string}` | `project:${string}`;

export interface StudioConnector {
  id: string;
  name: string;
  scope: StudioConnectorScope;
  kind: "mcp" | "integration";
}

export type StudioConnectorsResult =
  | { status: "ready"; connectors: readonly StudioConnector[]; error: null }
  | { status: "error"; connectors: readonly StudioConnector[]; error: string };

export interface StudioConnectorsSource {
  list(signal: AbortSignal): Promise<StudioConnectorsResult>;
}

export const STUDIO_CONNECTORS_LOAD_ERROR = "Could not load all connections.";
const MAX_CONNECTORS = 100;
const MAX_DISPLAY_NAME = 200;
const MCP_TIMEOUT_MS = 10_000;

function displayName(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, MAX_DISPLAY_NAME);
}

/** The same owner-session reads as MCP Settings. Their account-level rows have no computer or project binding. */
export function createStudioConnectorsSource(
  client: Pick<MatrixClient, "mcp">,
  integrations: GatewayIntegrationInventoryTransport,
): StudioConnectorsSource {
  return {
    async list(signal) {
      const [mcp, accounts] = await Promise.allSettled([
        client.mcp.servers.list({ includeDiagnostics: true }, { signal, timeoutMs: MCP_TIMEOUT_MS }),
        listActiveGatewayIntegrations(integrations, signal),
      ]);
      const items = new Map<string, StudioConnector>();
      if (mcp.status === "fulfilled") {
        for (const server of mcp.value.items) {
          const name = displayName(server.name);
          if (server.enabled && server.status === "ready" && name) {
            items.set(server.id, { id: `mcp:${server.id}`, name, scope: "global", kind: "mcp" });
          }
        }
      }
      if (accounts.status === "fulfilled") {
        for (const connection of accounts.value) {
          const service = remoteMcpCatalogEntry(connection.service)?.name ?? displayIntegrationName(connection.service);
          const label = displayName(connection.accountLabel);
          const isDistinctLabel = label && !label.includes("@") && !URL.canParse(label)
            && ![connection.service, service.toLowerCase(), connection.accountEmail?.toLowerCase()].includes(label.toLowerCase());
          const name = displayName(isDistinctLabel ? `${service} · ${label}` : service);
          // Managed presets can appear on both routes with the same connection ID.
          items.set(connection.id, { id: `integration:${connection.id}`, name, scope: "global", kind: "integration" });
        }
      }
      const connectors = [...items.values()].slice(0, MAX_CONNECTORS);
      if (mcp.status === "rejected" || accounts.status === "rejected") {
        return { status: "error", connectors, error: STUDIO_CONNECTORS_LOAD_ERROR };
      }
      return { status: "ready", connectors, error: null };
    },
  };
}
