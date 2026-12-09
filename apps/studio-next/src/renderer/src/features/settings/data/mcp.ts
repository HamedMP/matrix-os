import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";

/**
 * 3g.19 MCP & connectors (`3062:18339`): the owner's custom MCP servers and the connector catalog,
 * through the computer's `/api/mcp-servers` broker (the gateway forwards it to the platform). On a
 * computer without the broker the gateway answers 503 `custom_mcp_unavailable`; the page says so.
 */

export const MCP_STATUS = ["pending", "auth_required", "ready", "degraded", "disabled", "action_required"] as const;
const Tool = z.object({ name: z.string().max(200), description: z.string().max(2000).default(""), approval: z.enum(["always_ask", "allow"]), enabled: z.boolean() }).passthrough();
export const McpServerSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().max(200),
  url: z.string().max(2048),
  authMode: z.enum(["none", "oauth", "bearer", "api_key"]),
  status: z.enum(MCP_STATUS),
  enabled: z.boolean(),
  revision: z.number().int(),
  tools: z.array(Tool).max(500),
}).passthrough();
export type McpServer = z.infer<typeof McpServerSchema>;
const Catalog = z.object({ presets: z.array(z.object({ id: z.string().max(128).optional(), name: z.string().max(200), url: z.string().max(2048), auth: z.string().max(40) }).passthrough()).max(200) }).passthrough();
export type McpPreset = z.infer<typeof Catalog>["presets"][number];

export class McpUnavailable extends Error {
  constructor() { super("custom_mcp_unavailable"); this.name = "McpUnavailable"; }
}

async function call<T>(path: string, schema: z.ZodType<T>, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const token = await currentBearer();
  const response = await fetch(path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
  });
  const json: unknown = await response.json().catch((error: unknown) => {
    console.warn("[settings] mcp non-JSON response", response.status, error instanceof Error ? error.name : typeof error);
    return null;
  });
  if (response.status === 503 && json && typeof json === "object" && (json as { error?: unknown }).error === "custom_mcp_unavailable") throw new McpUnavailable();
  if (!response.ok) throw new Error(`mcp request failed (${response.status})`);
  return schema.parse(json);
}

export const mcpApi = {
  list: () => call("/api/mcp-servers", z.array(McpServerSchema).max(100)),
  catalog: async () => (await call("/api/mcp-servers/catalog", Catalog)).presets,
  create: (input: { name: string; url: string; authMode: McpServer["authMode"] } | { catalogId: string }) => call("/api/mcp-servers", McpServerSchema, { method: "POST", body: input, timeoutMs: 30_000 }),
  connect: (id: string) => call(`/api/mcp-servers/${encodeURIComponent(id)}/connect`, z.object({ url: z.string().max(4096) }).passthrough(), { method: "POST", body: {}, timeoutMs: 30_000 }),
  setEnabled: (server: McpServer, enabled: boolean) => call(`/api/mcp-servers/${encodeURIComponent(server.id)}`, McpServerSchema, {
    method: "PATCH",
    body: { revision: server.revision, enabled, tools: server.tools.map((tool) => ({ name: tool.name, enabled: tool.enabled, approval: tool.approval })) },
  }),
  remove: (id: string) => call(`/api/mcp-servers/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE", body: {} }),
};

/** A server name from its URL ("https://mcp.context7.com/mcp" -> "context7"). */
export function nameFromUrl(value: string): string | null {
  const url = URL.parse(value.trim());
  if (!url || url.protocol !== "https:") return null;
  const parts = url.hostname.split(".").filter((part) => !["www", "mcp", "api"].includes(part));
  return (parts.length > 1 ? parts[parts.length - 2] : parts[0]) ?? null;
}

export const STATUS_PILL: Record<McpServer["status"], { label: string; tone: "done" | "info" | "needs-you" | "failed" | "neutral" }> = {
  ready: { label: "Running", tone: "done" },
  pending: { label: "Starting", tone: "info" },
  auth_required: { label: "Sign in", tone: "needs-you" },
  action_required: { label: "Needs you", tone: "needs-you" },
  degraded: { label: "Failed", tone: "failed" },
  disabled: { label: "Off", tone: "neutral" },
};
