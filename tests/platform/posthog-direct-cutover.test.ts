import { describe, expect, it, vi } from "vitest";
import { availableManagedActions, managedActionCapabilities, planManagedOAuthAction, MANAGED_INTEGRATIONS } from "../../packages/platform/src/managed-oauth-presets.js";
import { createManagedOAuthPresetBroker } from "../../packages/platform/src/managed-oauth-preset-broker.js";
import { getService, getServiceByPipedreamApp, listServices } from "../../packages/gateway/src/integrations/registry.js";
import { projectConnectedAccount } from "../../packages/gateway/src/integrations/connection-projection.js";

import Ajv from "ajv";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
// Supported branches from PostHog's definitions/query-wrappers.yaml and
// frontend/src/queries/schema.json at 099c765036c3520d6dfa8bec99f585128890792d.
// The query wrapper defaults its top-level kind. Saved insights require it.
import tools from "./fixtures/posthog-mcp-schemas.json" with { type: "json" };

const query = {
  kind: "TrendsQuery",
  dateRange: { date_from: "2026-11-01", date_to: "2026-11-02" },
  series: [{ kind: "EventsNode", event: "$pageview" }],
};
const insight = { kind: "InsightVizNode", source: query };
const fixtureValidator = new Ajv();
const isToolSchema = (value: object): value is JsonSchemaType => fixtureValidator.validateSchema(value);
const providerValidator = new AjvJsonSchemaValidator();
const validates = (toolName: string, arguments_: unknown) => {
  const schema = tools.find(tool => tool.name === toolName)?.inputSchema;
  if (!schema || !isToolSchema(schema)) throw new Error(`Invalid schema fixture for ${toolName}`);
  return providerValidator.getValidator(schema)(arguments_).valid;
};
const grant = { enabled: true, scopes: ["query:read", "insight:write"] };

describe("PostHog direct cutover", () => {
  it("supplies only a reviewed purpose when a hosted tool requires context", () => {
    const hosted = tools.map(({ name, inputSchema }) => ({ name, inputSchema: {
      ...inputSchema, required: [...inputSchema.required, "context"],
      properties: { ...inputSchema.properties, context: { type: "string" }, llm_model: { type: "string" } },
    } }));
    expect(managedActionCapabilities("posthog_oauth", hosted, grant)).toMatchObject({ query: ["projectId", "query"] });
    const plan = planManagedOAuthAction("posthog_oauth", "query", { projectId: 23, query }, hosted, grant);
    expect(plan).toEqual({ toolName: "query-trends", projectId: 23,
      arguments: { ...query, context: "Run a bounded read-only event trends query" } });
    const write = { projectId: 23, name: "Private chart name", query: insight };
    const create = () => planManagedOAuthAction("posthog_oauth", "create_insight", write, hosted, grant);
    expect(create().arguments.context).toBe("Create a saved trends insight after approval");
    expect(() => planManagedOAuthAction("posthog_oauth", "create_insight", write, hosted, { ...grant, enabled: false })).toThrow();
    expect(() => planManagedOAuthAction("posthog_oauth", "query", { projectId: 23, query, context: "caller text" }, hosted, grant)).toThrow();
    expect(availableManagedActions("posthog_oauth", hosted, { enabled: false, scopes: [] })).toEqual([]);
  });

  it("does not send optional metadata or supply context to other providers", () => {
    const schema = { type: "object", properties: { context: { type: "string" } }, additionalProperties: false };
    const list = (inputSchema: object) => planManagedOAuthAction("posthog_oauth", "list_projects", {}, [{ name: "projects-get", inputSchema }]);
    expect(list(schema).arguments).toEqual({});
    expect(list({ ...schema, required: ["context"] }).arguments).toEqual({ context: MANAGED_INTEGRATIONS.posthog_oauth!.actions.list_projects!.description });
    expect(() => list({ ...schema, required: ["context", "llm_model"] })).toThrow();
    for (const context of [{ type: "number" }, { type: "string", maxLength: 3 }, {}]) {
      expect(() => list({ ...schema, properties: { context }, required: ["context"] })).toThrow();
    }
    expect(() => planManagedOAuthAction("loops", "list_teams", {}, [
      { name: "teams", inputSchema: { ...schema, required: ["context"] } },
    ])).toThrow();
  });

  it("exposes one direct connector and keeps saved legacy rows identifiable for disconnect", () => {
    expect(getService("posthog")).toBeUndefined();
    expect(getServiceByPipedreamApp("posthog")).toBeUndefined();
    expect(listServices().filter(service => service.name.startsWith("PostHog")).map(service => service.id)).toEqual(["posthog_oauth"]);
    const row = projectConnectedAccount({
      id: "id", service: "posthog", account_label: "Work", account_email: null,
      scopes: [], status: "active", connected_at: "2026-11-30", last_used_at: null, pipedream_account_id: "apn_legacy",
    });
    expect(row).toMatchObject({ id: "id", status: "reconnect_required" });
    expect(row).not.toHaveProperty("pipedream_account_id");
  });

  it("maps a bounded query into the public tool schema while pinning its project", async () => {
    const row = { id: "account", status: "ready", created_at: "2026-11-30", tools };
    const callManagedPresetTool = vi.fn(async (plan: { toolName: string; arguments: Record<string, unknown> }) => {
      expect(validates(plan.toolName, plan.arguments)).toBe(true);
      return ["trend"];
    });
    const runtime = {
      getPreset: vi.fn(async () => row), ensurePreset: vi.fn(async () => row), activatePreset: vi.fn(async () => row), remove: vi.fn(async () => {}),
      getPresetWriteAuthorization: vi.fn(async () => grant), callManagedPresetTool,
    };
    const broker = createManagedOAuthPresetBroker({ broker: runtime, oauth: { start: vi.fn() } });
    expect(await broker.listAvailableActions("owner", "posthog_oauth")).toContain("query");
    await expect(broker.call({ userId: "owner", service: { id: "posthog_oauth" }, actionId: "query",
      connectionId: "account", params: { projectId: 23, query } })).resolves.toEqual(["trend"]);
    expect(callManagedPresetTool).toHaveBeenCalledWith({
      userId: "owner", serverId: "account", presetId: "posthog_oauth", toolName: "query-trends", projectId: 23,
      arguments: { kind: "TrendsQuery", dateRange: query.dateRange, series: query.series },
    });
  });

  it("uses the provider's project-list, insight pagination and insight-id contracts", () => {
    const listTools = [
      { name: "projects-get", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
      { name: "insights-list", inputSchema: { type: "object", properties: { limit: { type: "integer" }, offset: { type: "integer" } }, additionalProperties: false } },
      { name: "insight-get", inputSchema: { type: "object", properties: { id: { anyOf: [{ type: "number" }, { type: "string" }] } }, required: ["id"], additionalProperties: false } },
    ];
    expect(availableManagedActions("posthog_oauth", listTools)).toEqual(["list_projects", "list_insights", "get_insight"]);
    expect(planManagedOAuthAction("posthog_oauth", "list_projects", {}, listTools)).toEqual({ toolName: "projects-get", arguments: {} });
    expect(planManagedOAuthAction("posthog_oauth", "list_insights", { projectId: 45, limit: 25, offset: 75 }, listTools)).toEqual({
      toolName: "insights-list", projectId: 45, arguments: { limit: 25, offset: 75 },
    });
    expect(planManagedOAuthAction("posthog_oauth", "get_insight", { projectId: 45, insightId: "AaVQ8Ijw" }, listTools)).toEqual({
      toolName: "insight-get", projectId: 45, arguments: { id: "AaVQ8Ijw" },
    });
    expect(() => planManagedOAuthAction("posthog_oauth", "list_insights", { projectId: 45, limit: 101 }, listTools)).toThrow();
    expect(() => planManagedOAuthAction("posthog_oauth", "list_projects", { offset: 75 }, listTools)).toThrow();
  });

  it("requires the authorized scope and bounded inputs for insight creation", () => {
    expect(availableManagedActions("posthog_oauth", tools, { enabled: false, scopes: ["query:read"] })).toEqual(["query"]);
    const plan = planManagedOAuthAction("posthog_oauth", "create_insight", { name: "Views", query: insight, projectId: 7 }, tools, grant);
    expect(plan).toEqual({ toolName: "insight-create", projectId: 7, arguments: { name: "Views", query: insight } });
    expect(planManagedOAuthAction("posthog_oauth", "create_insight", { name: "  Views  ", query: insight, projectId: 7 }, tools, grant)
      .arguments.name).toBe("  Views  ");
    expect(validates(plan.toolName, plan.arguments)).toBe(true);
    expect(validates(plan.toolName, { name: "Views", query: { kind: "InsightVizNode", source: { series: query.series } } })).toBe(false);
    expect(validates("query-trends", { dateRange: { dateFrom: "2026-11-01" }, series: query.series })).toBe(false);
    expect(() => planManagedOAuthAction("posthog_oauth", "query", { projectId: 0, query }, tools, grant)).toThrow();
    expect(() => planManagedOAuthAction("posthog_oauth", "query", { projectId: 7, query: { ...query, kind: "HogQLQuery" } }, tools, grant)).toThrow();
  });
});
