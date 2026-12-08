import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { memoryToolDefinitions } from "../../kernel/dist/tools/memory-tools.js";
import type { GatewayFetcher } from "../../kernel/dist/tools/integrations.js";

/**
 * WS-5 memory tools: `memory_recall` on every Core surface, `memory_remember` only on action (call) surfaces, the same
 * split the gateway enforces on the run grant. The gateway's learning policy decides the rest.
 */
export function registerMemoryTools(server: McpServer, fetcher: GatewayFetcher | undefined, options: { remember: boolean }): void {
  for (const definition of memoryToolDefinitions(fetcher)) {
    if (definition.name === "memory_remember" && !options.remember) continue;
    server.registerTool(definition.name, {
      description: definition.description, inputSchema: definition.schema, annotations: definition.annotations,
    }, definition.handler);
  }
}
