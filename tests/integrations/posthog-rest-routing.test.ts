import { describe, expect, it, vi } from "vitest";
import { createIntegrationRoutes, type IntegrationRoutesOpts } from "../../packages/gateway/src/integrations/routes.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";

const owner = "owner_posthog";
const id = "10000000-0000-4000-8000-000000000003";
const label = "PostHog EU API";
const legacy = { service: "posthog", action: "list_projects", label, connectionId: id, params: { region: "eu", limit: 3, offset: 2 } };
const page = { count: 6, next: "https://eu.posthog.com/api/projects/?limit=3&offset=5", previous: null, results: [{ id: 21, name: "Project" }] };

function fixture() {
  const connect = vi.fn(async () => ({ url: "https://eu.posthog.com/oauth/authorize/?state=fixture" }));
  const call = vi.fn(async () => page);
  const broker = { connect, call, isPostHogRestAvailable: (region: string) => region === "eu",
    listConnections: async () => [{ id, service: "posthog_oauth", account_label: label, account_email: null, status: "active" }] };
  const routes = createIntegrationRoutes({ db: {} as PlatformDb, webhookSecret: "fixture-only", resolveUserId: async () => owner,
    mcpPresetBroker: broker as unknown as IntegrationRoutesOpts["mcpPresetBroker"] });
  const request = (path: string, body: Record<string, unknown>) => routes.request(path,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { request, connect, call };
}

describe("PostHog regional REST through owner integration routes", () => {
  it("starts a separate regional PostHog grant using the same catalog identity", async () => {
    const { request, connect } = fixture();
    const response = await request("/connect", { service: "posthog_oauth", label, region: "eu" });
    expect(response.status).toBe(200);
    expect(connect).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ id: "posthog_oauth" }), label, { postHogRegion: "eu" });
    expect((await request("/connect", { service: "posthog_oauth", region: "us" })).status).toBe(503);
    expect((await request("/connect", { service: "figma", region: "eu" })).status).toBe(400);
    expect(connect).toHaveBeenCalledOnce();
  });

  it("preserves numeric pagination and the raw REST envelope on an exact saved connection", async () => {
    const { request, call } = fixture();
    const response = await request("/call", legacy);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: page, service: "posthog", action: "list_projects" });
    expect(call).toHaveBeenCalledExactlyOnceWith({ userId: owner, service: expect.objectContaining({ id: "posthog_oauth" }),
      actionId: "list_projects", params: legacy.params, connectionId: id });
  });

  it("permits the exact scoped read and refuses a write or an unresolved account", async () => {
    const { request, call } = fixture();
    const accountBinding = { connectionId: id, service: "posthog", accountLabel: label, expectedEmail: null };
    const response = await request("/read-call", { ...legacy, accountBinding });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(page);
    expect((await request("/read-call", { ...legacy, accountBinding, action: "update_insight", params: { region: "eu", projectId: 21, insightId: 33, name: "changed" } })).status).toBe(403);
    expect((await request("/call", { ...legacy, connectionId: undefined })).status).toBe(409);
    expect(call).toHaveBeenCalledOnce();
  });
});
