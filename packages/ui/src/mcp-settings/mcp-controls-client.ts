import { z } from "zod/v4";
import {
  MCP_BUILTIN_SETTINGS_PATH, McpBuiltinListSchema, McpBuiltinSetResultSchema, type McpBuiltinId,
} from "@matrix-os/contracts/public-api/mcp";
import type { McpBuiltin } from "./BuiltinMcpRows";

/** A stale revision on `PATCH /api/mcp-servers/:id` (HTTP 409): refresh instead of reporting a failure. */
export class McpServerConflictError extends Error {
  constructor() { super("revision_conflict"); this.name = "McpServerConflictError"; }
}

/**
 * JSON transport bound to the selected computer. Web wraps `fetch`, Electron the session's ApiClient; each throws
 * McpServerConflictError for a 409 and an Error for any other failure.
 */
export interface McpControlsTransport {
  get(path: string): Promise<unknown>;
  put(path: string, body: unknown): Promise<unknown>;
  patch(path: string, body: unknown): Promise<unknown>;
}

const SERVER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RevisionSchema = z.object({ revision: z.number().int().nonnegative() });

/** WS-2 3g.19 wire (requests/ws2-fid-settings-mcp-controls.md): built-in switches and connected-server Turn off. */
export function createMcpControlsClient(transport: McpControlsTransport) {
  return {
    async listBuiltins(): Promise<McpBuiltin[]> {
      return McpBuiltinListSchema.parse(await transport.get(MCP_BUILTIN_SETTINGS_PATH)).items;
    },
    async setBuiltin(serverId: McpBuiltinId, enabled: boolean): Promise<McpBuiltin> {
      if (!SERVER_ID.test(serverId)) throw new Error("invalid_server_id");
      return McpBuiltinSetResultSchema.parse(await transport.put(`${MCP_BUILTIN_SETTINGS_PATH}/${serverId}`, { enabled })).server;
    },
    /** Reads the current revision, then turns the server off at it. */
    async turnOff(serverId: string): Promise<void> {
      if (!SERVER_ID.test(serverId)) throw new Error("invalid_server_id");
      const { revision } = RevisionSchema.parse(await transport.get(`/api/mcp-servers/${serverId}`));
      await transport.patch(`/api/mcp-servers/${serverId}`, { revision, enabled: false });
    },
  };
}
export type McpControlsClient = ReturnType<typeof createMcpControlsClient>;

/** Web transport: same-origin gateway fetch with a timeout. */
export function fetchMcpControlsTransport(base: string, fetcher: typeof fetch = fetch): McpControlsTransport {
  const send = async (path: string, init: RequestInit = {}) => {
    const response = await fetcher(`${base}${path}`, {
      ...init, credentials: "include", cache: "no-store", signal: AbortSignal.timeout(10_000),
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    });
    if (response.status === 409) throw new McpServerConflictError();
    if (!response.ok) throw new Error(`mcp_controls_failed_${response.status}`);
    return response.json() as Promise<unknown>;
  };
  return {
    get: (path) => send(path),
    put: (path, body) => send(path, { method: "PUT", body: JSON.stringify(body) }),
    patch: (path, body) => send(path, { method: "PATCH", body: JSON.stringify(body) }),
  };
}
