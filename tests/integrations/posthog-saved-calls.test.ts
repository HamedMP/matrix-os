import { describe, expect, it, vi } from "vitest";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createManagedOAuthPresetBroker } from "../../packages/platform/src/managed-oauth-preset-broker.js";

const ownerId = "owner_posthog";
const connectionId = "10000000-0000-4000-8000-000000000001";
const oldConnectionId = "10000000-0000-4000-8000-000000000002";
const projectId = 29;
const metadata = { projectId, insightId: 31, name: "n".repeat(255), description: "Updated" };
const tools = [
  { name: "insight-get", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false } },
  { name: "insight-update", inputSchema: { type: "object", properties: { id: { type: "string" }, name: { type: "string", maxLength: 400 }, description: { type: "string", maxLength: 400 } }, required: ["id"], additionalProperties: false } },
];

function fixture(userId = ownerId) {
  const providerCall = vi.fn(async () => ({ ok: true }));
  const getPreset = vi.fn(async (userId: string, presetId: string) => userId === ownerId && presetId === "posthog_oauth"
    ? { id: connectionId, status: "ready", created_at: "2026-11-30", tools } : null);
  const broker = createManagedOAuthPresetBroker({ broker: {
    getPreset, ensurePreset: vi.fn(), remove: vi.fn(), callManagedPresetTool: providerCall,
    getPresetWriteAuthorization: async () => ({ enabled: true, scopes: ["insight:read", "insight:write"] }),
  }, oauth: { start: vi.fn() } });
  const listAccounts = vi.fn();
  const routes = createIntegrationRoutes({ db: {} as PlatformDb, webhookSecret: "fixture-only",
    pipedream: { listAccounts, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient,
    resolveUserId: async () => userId, mcpPresetBroker: broker });
  return { providerCall, listAccounts, getPreset,
    request: (path: string, body: Record<string, unknown>) => routes.request(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }) };
}

const savedRead = { service: "posthog", action: "get_insight", label: "PostHog", params: { projectId, insightId: 31 } };
const savedWrite = { service: "posthog", action: "update_insight", params: metadata };

describe("saved PostHog calls after owner rebinding", () => {
  it("routes the old update id and numeric insight id through the exact native grant", async () => {
    const { request, providerCall, listAccounts } = fixture();
    const response = await request("/call", { ...savedWrite, connectionId });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true }, service: "posthog", action: "update_insight" });
    expect(providerCall).toHaveBeenCalledExactlyOnceWith({ userId: ownerId, serverId: connectionId, presetId: "posthog_oauth",
      toolName: "insight-update", projectId, arguments: { id: "31", name: metadata.name, description: metadata.description } });
    expect(listAccounts).not.toHaveBeenCalled();
  });

  it("uses the complete selected account snapshot for a scoped read", async () => {
    const { request, providerCall } = fixture();
    const accountBinding = { service: "posthog", connectionId, accountLabel: "PostHog", expectedEmail: null };
    expect((await request("/read-call", { ...savedRead, accountBinding })).status).toBe(200);
    expect(providerCall).toHaveBeenCalledExactlyOnceWith({ userId: ownerId, serverId: connectionId, presetId: "posthog_oauth",
      toolName: "insight-get", projectId, arguments: { id: "31" } });
    expect((await request("/read-call", { ...savedRead, accountBinding: { ...accountBinding, expectedEmail: "another@example.test" } })).status).toBe(403);
    expect((await request("/read-call", { ...savedWrite, label: "PostHog", accountBinding })).status).toBe(403);
    expect(providerCall).toHaveBeenCalledOnce();
  });

  it("reports how to rebind before loading credentials when an account or legacy region remains unresolved", async () => {
    const { request, providerCall, getPreset, listAccounts } = fixture();
    const requests = [request("/call", savedWrite), request("/read-call", savedRead),
      request("/call", { ...savedWrite, connectionId, params: { ...metadata, region: "eu" } })];
    for (const response of await Promise.all(requests)) {
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "integration_rebind_required", service: "posthog_oauth" });
    }
    expect(getPreset).not.toHaveBeenCalled();
    expect(providerCall).not.toHaveBeenCalled();
    expect(listAccounts).not.toHaveBeenCalled();
  });

  it("does not switch to a replacement OAuth account between inventory and dispatch", async () => {
    const { request, getPreset, providerCall } = fixture();
    const current = await getPreset(ownerId, "posthog_oauth");
    let postHogReads = 0;
    getPreset.mockImplementation(async (userId, presetId) => {
      if (userId !== ownerId || presetId !== "posthog_oauth") return null;
      return { ...current!, id: postHogReads++ === 0 ? connectionId : oldConnectionId };
    });
    expect((await request("/call", { ...savedWrite, connectionId })).status).toBe(502);
    expect(providerCall).not.toHaveBeenCalled();
  });

  it("retires the old Core connection without dispatching a saved Core write", async () => {
    const execute = vi.fn();
    const apps = createCoreConnectedApps({ db: {
      listConnectedServices: async () => [{ id: oldConnectionId, user_id: ownerId, service: "posthog", status: "active",
        pipedream_account_id: "old_personal_key", account_label: "PostHog", account_email: null, scopes: [],
        connected_at: new Date(), last_used_at: null }],
      getUserById: vi.fn(), touchServiceUsage: vi.fn(),
    }, pipedream: {} as PipedreamConnectClient, execute });
    expect(await apps.list(ownerId)).toEqual([]);
    await expect(apps.call({ userId: ownerId, connectionId: oldConnectionId, action: "update_insight", arguments: metadata,
      signal: AbortSignal.timeout(1000) })).rejects.toMatchObject({ code: "forbidden" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses stale grants, a different owner, missing projects and out-of-contract writes", async () => {
    const owner = fixture();
    const otherOwner = fixture("other_owner");
    expect((await owner.request("/call", { ...savedWrite, connectionId: oldConnectionId })).status).toBe(403);
    expect((await otherOwner.request("/call", { ...savedWrite, connectionId })).status).toBe(403);
    expect((await owner.request("/read-call", { ...savedRead, connectionId, params: { insightId: 31 } })).status).toBe(400);
    expect((await owner.request("/call", { ...savedWrite, connectionId, params: { ...metadata, description: "d".repeat(401) } })).status).toBe(400);
    expect((await owner.request("/call", { ...savedWrite, connectionId, params: { ...metadata, query: {} } })).status).toBe(400);
    expect(owner.providerCall).not.toHaveBeenCalled();
    expect(otherOwner.providerCall).not.toHaveBeenCalled();
  });
});
