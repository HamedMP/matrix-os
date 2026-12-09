import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";

/**
 * MCP server status (spec 2773 A5, M6): the owner's connected MCP servers and
 * Matrix's own Core MCP, so Settings and outside agents can see what is
 * unavailable and retry it. Never carries URLs, credentials or raw upstream
 * errors: a failure is one of the fixed `reason` codes.
 */
export const McpServerStatusSchema = z.enum(["ready", "pending", "auth_required", "degraded", "disabled", "action_required", "unavailable"]);
export const McpServerReasonSchema = z.enum(["auth_expired", "unreachable", "too_many_tools", "conflict", "managed_elsewhere", "unknown"]);

export const McpServerSummarySchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  /** Only the host, for recognition; never the full URL. */
  host: z.string().max(253).nullable(),
  status: McpServerStatusSchema,
  enabled: z.boolean(),
  /** `null` while unknown (never discovered or unavailable): not the same as 0 tools. */
  toolCount: z.number().int().min(0).max(1000).nullable(),
  reason: McpServerReasonSchema.nullable(),
});

export const McpServerListSchema = z.strictObject({
  items: z.array(McpServerSummarySchema).max(100),
});

export const McpServerRetryResultSchema = z.strictObject({
  server: McpServerSummarySchema,
  attempts: z.number().int().min(1).max(3),
});

export type McpServerSummary = z.infer<typeof McpServerSummarySchema>;
export type McpServerList = z.infer<typeof McpServerListSchema>;
export type McpServerRetryResult = z.infer<typeof McpServerRetryResultSchema>;

export const SCOPES = {
  "mcp.read": { tier: "ordinary", title: "See your connected MCP servers and their status", warning: "" },
  "mcp.retry": { tier: "ordinary", title: "Retry connecting an MCP server", warning: "" },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "mcp.servers.list": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "mcp.read",
    input: z.strictObject({}),
    output: McpServerListSchema,
  },
  "mcp.servers.retry": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "mcp.retry",
    input: z.strictObject({ serverId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/) }),
    output: McpServerRetryResultSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "mcp.servers.list": { title: "List MCP servers and their status", stability: "beta", grantableTo: ["view", "token"], http: true },
  "mcp.servers.retry": { title: "Retry an MCP server", stability: "beta", grantableTo: ["token"], http: true },
} as const satisfies Record<string, PublicApiBinding>;
