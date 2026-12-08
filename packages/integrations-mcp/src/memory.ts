import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { memoryToolDefinitions } from "../../kernel/dist/tools/memory-tools.js";
import type { GatewayFetcher } from "../../kernel/dist/tools/integrations.js";

/** WS-5 memory tools on every Core surface; the gateway's run-scope allowlist and learning policy decide the rest. */
export function registerMemoryTools(server: McpServer, fetcher?: GatewayFetcher): void {
  for (const definition of memoryToolDefinitions(fetcher)) {
    server.registerTool(definition.name, {
      description: definition.description, inputSchema: definition.schema, annotations: definition.annotations,
    }, definition.handler);
  }
}
