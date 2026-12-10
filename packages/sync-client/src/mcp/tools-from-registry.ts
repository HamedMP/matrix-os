import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { clientErrorMessage, isMatrixClientError, type MatrixClient } from "@matrix-os/client";
import {
  APP_OS_OPERATIONS, appOsScopeSatisfied, type AppOsOperation, type AppOsOperationName, type AppOsScope,
} from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, PUBLIC_SSE_STREAMS, coreMcpOperations, isPublicSseStreamName, mcpToolName, type PublicSseInput } from "@matrix-os/contracts/public-api";

/** MCP tool output cap (spec 2773 resource management). */
export const MAX_MCP_TOOL_OUTPUT_BYTES = 256 * 1024;
const ComputerArg = z.string().min(1).max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
  .describe("Runtime slot of the Matrix computer, for example primary (default)");

export interface RegistryTool { name: string; operation: AppOsOperationName; title: string; target: "gateway" | "platform"; kind: "call" | "subscribe" }

/** Bounds of a stream read tool (spec 2773 M2). */
export const MAX_STREAM_READ_EVENTS = 500;
export const MAX_STREAM_READ_WAIT_SECONDS = 600;

/**
 * The tools `matrix mcp` lists (spec 2773 M1-M2): every bound call operation
 * with an `mcp` binding, named by `mcp.name` or the operation with `.` as `_`,
 * left out when the token's scopes do not cover it. Approve scopes never
 * appear. `reserved` names (the legacy tools) are skipped.
 */
export function registryTools(options: { scopes: readonly string[] | null; reserved?: ReadonlySet<string> }): RegistryTool[] {
  const tools: RegistryTool[] = [];
  for (const { name, binding, operation } of coreMcpOperations()) {
    if (options.scopes !== null && (!binding.grantableTo.includes("token") || !appOsScopeSatisfied(options.scopes as AppOsScope[], operation.scope!))) continue;
    const tool = mcpToolName(name, binding);
    if (options.reserved?.has(tool)) continue;
    tools.push({ name: tool, operation: name, title: `matrix · ${name}`, target: operation.target === "platform" ? "platform" : "gateway", kind: operation.kind });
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
    if (tool.kind === "subscribe") {
      registerStreamReadTool(server, tool, options.client, options.defaultComputer ?? "primary");
      continue;
    }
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

const StreamReadInput = {
  computer: ComputerArg.optional(),
  limit: z.number().int().min(1).max(MAX_STREAM_READ_EVENTS).optional().describe("At most this many events (default 100)"),
  waitSeconds: z.number().int().min(0).max(MAX_STREAM_READ_WAIT_SECONDS).optional().describe("Wait up to this long for the first event (default 0)"),
};

/**
 * A bounded read of a stream (spec 2773 M2): events after `after`, returned
 * once `limit` arrive or the wait ends, with the cursor to continue from.
 * An outside agent never blocks longer than 600 s.
 */
function registerStreamReadTool(server: McpServer, tool: RegistryTool, client: MatrixClient, defaultComputer: string) {
  const operation = tool.operation;
  if (!isPublicSseStreamName(operation)) return;
  const { after, ...filters } = PUBLIC_SSE_STREAMS[operation].input.shape;
  server.registerTool(tool.name, {
    title: tool.title,
    description: `Read events of ${tool.operation} after a cursor, bounded to ${MAX_STREAM_READ_EVENTS} events and ${MAX_STREAM_READ_WAIT_SECONDS} s.`,
    inputSchema: { ...StreamReadInput, ...filters, after: after.describe("Cursor from an earlier read. Omit to start from now.") },
  }, async (args: PublicSseInput<typeof operation> & { computer?: string; limit?: number; waitSeconds?: number }) => {
    const { computer = defaultComputer, limit = 100, waitSeconds = 0, ...input } = args;
    const waitMs = waitSeconds * 1000;
    // Room for the envelope; events past the budget wait for the next read, from the last kept cursor.
    const budget = MAX_MCP_TOOL_OUTPUT_BYTES - 1024;
    const events: unknown[] = [];
    let bytes = 0;
    let truncated = false;
    let cursor: string | undefined = args.after;
    let error: string | null = null;
    await new Promise<void>((resolve) => {
      let settle: ReturnType<typeof setTimeout> | null = null;
      let done = false;
      let subscription: { close(): void } | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (settle) clearTimeout(settle);
        subscription?.close();
        resolve();
      };
      subscription = client.computer(computer).subscribe(operation, {
        ...input,
        onEvent: (event, frame) => {
          if (done) return;
          const size = Buffer.byteLength(JSON.stringify(event)) + 1;
          if (bytes + size > budget) { truncated = true; finish(); return; }
          bytes += size;
          events.push(event);
          cursor = frame.cursor;
          if (events.length >= limit) finish();
          // Once events flow, return shortly after the burst instead of waiting out the full window.
          else { if (settle) clearTimeout(settle); settle = setTimeout(finish, 250); }
        },
        resync: async () => { error = "resync_required"; finish(); return undefined; },
        onError: (code) => { error = code; finish(); },
      });
      // A subscribe that failed synchronously already finished; close what it returned.
      if (done) subscription.close();
      else settle = setTimeout(finish, Math.max(waitMs, 250));
    });
    if (error && events.length === 0) {
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: { code: error, message: error === "resync_required" ? "The cursor is too old; read the current state, then read again without a cursor." : clientErrorMessage(error) } }) }] };
    }
    if (truncated && events.length === 0) {
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: { code: "payload_too_large", message: "One event is larger than 256 KB." } }) }] };
    }
    return capped({ ok: true, events, cursor: cursor ?? null, ...(truncated ? { more: true } : {}) });
  });
}
