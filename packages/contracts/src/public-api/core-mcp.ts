import { APP_OS_OPERATIONS, type AppOsOperation, type AppOsOperationName } from "#app-os/operations";
import { PUBLIC_API_BINDINGS, type PublicApiBinding } from "#public-api/bindings";
import { isTokenGrantableScope } from "#public-api/tokens";

export interface CoreMcpOperation { name: AppOsOperationName; binding: PublicApiBinding; operation: AppOsOperation }

/**
 * The operations `matrix mcp` serves as Core MCP tools (spec 2773 M1, M2): an
 * `mcp` binding, a token-grantable scope, and not host-only; a stream only
 * from a computer. One rule for the MCP server and the Settings tool count.
 */
export function coreMcpOperations(): CoreMcpOperation[] {
  const out: CoreMcpOperation[] = [];
  for (const [name, binding] of Object.entries(PUBLIC_API_BINDINGS) as [AppOsOperationName, PublicApiBinding][]) {
    if (!binding.mcp) continue;
    const operation = APP_OS_OPERATIONS[name] as AppOsOperation;
    if (operation.target === "host" || operation.scope === null) continue;
    if (operation.kind === "subscribe" && operation.target !== "gateway") continue;
    if (!isTokenGrantableScope(operation.scope)) continue;
    out.push({ name, binding, operation });
  }
  return out;
}
