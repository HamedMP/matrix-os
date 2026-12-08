import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { clientErrorMessage, isMatrixClientError, type MatrixClient } from "@matrix-os/client";
import {
  APP_OS_OPERATIONS, appOsScopeSatisfied, type AppOsOperation, type AppOsOperationName, type AppOsScope,
} from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, isTokenGrantableScope, mcpToolName, type PublicApiBinding } from "@matrix-os/contracts/public-api";

/** MCP tool output cap (spec 2773 resource management). */
export const MAX_MCP_TOOL_OUTPUT_BYTES = 256 * 1024;
const ComputerArg = z.string().min(1).max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
  .describe("Runtime slot of the Matrix computer, for example primary (default)");

export interface RegistryTool { name: string; operation: AppOsOperationName; title: string; target: "gateway" | "platform" }

/**
 * The tools `matrix mcp` lists (spec 2773 M1-M2): every bound call operation
 * with an `mcp` binding, named by `mcp.name` or the operation with `.` as `_`,
 * left out when the token's scopes do not cover it. Approve scopes never
 * appear. `reserved` names (the legacy tools) are skipped.
 */
export function registryTools(options: { scopes: readonly string[] | null; reserved?: ReadonlySet<string> }): RegistryTool[] {
  const tools: RegistryTool[] = [];
  for (const [name, binding] of Object.entries(PUBLIC_API_BINDINGS) as [AppOsOperationName, PublicApiBinding][]) {
    if (!binding.mcp) continue;
    const operation = APP_OS_OPERATIONS[name] as AppOsOperation;
    if (operation.kind !== "call" || operation.target === "host" || operation.scope === null) continue;
    if (!isTokenGrantableScope(operation.scope)) continue;
    if (options.scopes !== null && (!binding.grantableTo.includes("token") || !appOsScopeSatisfied(options.scopes as AppOsScope[], operation.scope))) continue;
    const tool = mcpToolName(name, binding);
    if (options.reserved?.has(tool)) continue;
    tools.push({ name: tool, operation: name, title: `matrix · ${name}`, target: operation.target === "platform" ? "platform" : "gateway" });
  }
  return tools.sort((a, b) => a.name.localeCompare(b.name));
}

function capped(value: unknown) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > MAX_MCP_TOOL_OUTPUT_BYTES) {
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: { code: "payload_too_large", message: "The result is larger than 256 KB." } }) }] };
  }
  return { content: [{ type: "text" as const, text }] };
}

/** Registers the registry tools on a server; calls go through `@matrix-os/client` only. */
export function registerRegistryTools(server: McpServer, options: {
  client: MatrixClient;
  scopes: readonly string[] | null;
  reserved?: ReadonlySet<string>;
  defaultComputer?: string;
}): RegistryTool[] {
  const tools = registryTools(options);
  for (const tool of tools) {
    const operation = APP_OS_OPERATIONS[tool.operation] as AppOsOperation & { kind: "call" };
    const shape = operation.input instanceof z.ZodObject ? (operation.input as z.ZodObject).shape : {};
    const inputSchema = tool.target === "gateway" ? { ...shape, computer: ComputerArg.optional() } : shape;
    server.registerTool(tool.name, {
      title: tool.title,
      description: `${PUBLIC_API_BINDINGS[tool.operation as keyof typeof PUBLIC_API_BINDINGS]?.title ?? tool.operation}. Matrix operation ${tool.operation}.`,
      inputSchema,
    }, async (args: Record<string, unknown>) => {
      try {
        const { computer, ...input } = args;
        if (tool.target === "platform") {
          const platform = options.client as unknown as Record<string, unknown>;
          const parts = tool.operation.split(".");
          let fn: unknown = platform;
          for (const part of parts) fn = (fn as Record<string, unknown> | undefined)?.[part];
          if (typeof fn !== "function") throw new Error("unavailable");
          // computers.get takes a slot, the rest an input object.
          const result = tool.operation === "computers.get" ? await (fn as (slot: string) => Promise<unknown>)(String(input.computer ?? args.computer ?? ""))
            : await (fn as (value: unknown) => Promise<unknown>)(input);
          return capped({ ok: true, result });
        }
        const slot = typeof computer === "string" ? computer : options.defaultComputer ?? "primary";
        const result = await options.client.computer(slot).call(tool.operation as never, input);
        return capped({ ok: true, computer: slot, result });
      } catch (error: unknown) {
        const code = isMatrixClientError(error) ? error.code : "unavailable";
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: { code, message: clientErrorMessage(code) } }) }] };
      }
    });
  }
  return tools;
}
