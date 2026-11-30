import { describe, expect, it, vi } from "vitest";
import { availableManagedActions, planManagedOAuthAction } from "../../packages/platform/src/managed-oauth-presets.js";
import { createManagedOAuthPresetBroker } from "../../packages/platform/src/managed-oauth-preset-broker.js";
import { getService, getServiceByPipedreamApp, listServices } from "../../packages/gateway/src/integrations/registry.js";
import { projectConnectedAccount } from "../../packages/gateway/src/integrations/connection-projection.js";

const query = {
  kind: "TrendsQuery",
  dateRange: { date_from: "2026-11-01", date_to: "2026-11-02" },
  series: [{ kind: "EventsNode", event: "$pageview" }],
};
const insight = { kind: "InsightVizNode", source: query };
const tools = [
  { name: "query-trends", inputSchema: {
    type: "object",
    properties: { dateRange: { type: "object" }, series: { type: "array" }, interval: { type: "string" } },
    required: ["dateRange", "series"], additionalProperties: false,
  } },
  { name: "insight-create", inputSchema: {
    type: "object",
    properties: { name: { type: "string" }, query: { type: "object" }, description: { type: "string" } },
    required: ["name", "query"], additionalProperties: false,
  } },
];
const grant = { enabled: true, scopes: ["query:read", "insight:write"] };

describe("PostHog direct cutover", () => {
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
    const callManagedPresetTool = vi.fn(async () => ["trend"]);
    const runtime = {
      getPreset: vi.fn(async () => row), ensurePreset: vi.fn(async () => row), remove: vi.fn(async () => {}),
      getPresetWriteAuthorization: vi.fn(async () => grant), callManagedPresetTool,
    };
    const broker = createManagedOAuthPresetBroker({ broker: runtime, oauth: { start: vi.fn() } });
    expect(await broker.listAvailableActions("owner", "posthog_oauth")).toContain("query");
    await expect(broker.call({ userId: "owner", service: { id: "posthog_oauth" }, actionId: "query",
      connectionId: "account", params: { projectId: 23, query } })).resolves.toEqual(["trend"]);
    expect(callManagedPresetTool).toHaveBeenCalledWith({
      userId: "owner", serverId: "account", presetId: "posthog_oauth", toolName: "query-trends", projectId: 23,
      arguments: { dateRange: query.dateRange, series: query.series },
    });
  });

  it("requires the authorized scope and bounded inputs for insight creation", () => {
    expect(availableManagedActions("posthog_oauth", tools, { enabled: false, scopes: ["query:read"] })).toEqual(["query"]);
    expect(planManagedOAuthAction("posthog_oauth", "create_insight", { name: "Views", query: insight, projectId: 7 }, tools, grant))
      .toEqual({ toolName: "insight-create", projectId: 7, arguments: { name: "Views", query: insight } });
    expect(() => planManagedOAuthAction("posthog_oauth", "query", { projectId: 0, query }, tools, grant)).toThrow();
    expect(() => planManagedOAuthAction("posthog_oauth", "query", { projectId: 7, query: { ...query, kind: "HogQLQuery" } }, tools, grant)).toThrow();
  });
});
