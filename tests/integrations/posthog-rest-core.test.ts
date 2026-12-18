import { expect, it, vi } from "vitest";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { CustomMcpBroker } from "../../packages/gateway/src/integrations/custom-mcp/broker.js";
import { CoreToolService } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import * as crypto from "../../packages/gateway/src/integrations/custom-mcp/crypto.js";
import { createManagedPresetLifecycle } from "../../packages/platform/src/managed-preset-lifecycle.js";
import type { ManagedMcpPresetBroker } from "../../packages/platform/src/granola-preset-broker.js";
import { createDeferredManagedPresetBroker, createManagedPresetRouter } from "../../packages/platform/src/managed-preset-router.js";
import { createPostHogRestStartup } from "../../packages/platform/src/posthog-rest-startup.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const organization = "10000000-0000-4000-8000-000000000001";
const providerSubject = "10000000-0000-4000-8000-000000000002";

it("retains one PostHog app through regional OAuth, exact Core write approval and account deletion", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = await db.createUser({ clerkId: "clerk_posthog_rest", handle: "posthogrest", displayName: "PostHog fixture",
    email: "posthog@example.test", containerId: "container_posthog_rest" });
  const fixture = vi.fn<typeof fetch>(async url => {
    switch (new URL(String(url)).pathname) {
      case "/oauth/token/": return Response.json({ access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600,
        token_type: "Bearer", scope: "openid project:read query:read insight:write", scoped_teams: [7],
        scoped_organizations: [organization], posthog_region: "eu" });
      case "/oauth/userinfo/": return Response.json({ sub: providerSubject });
      case "/api/projects/": return Response.json({ count: 1, next: null, previous: null, results: [{ id: 7, organization }] });
      case "/api/projects/7/": return Response.json({ id: 7, organization });
      case "/api/projects/7/insights/11/": return Response.json({ id: 11, name: "Exact" });
      case "/oauth/revoke/": return new Response(null, { status: 200 });
      default: throw new Error("Unexpected request");
    }
  });
  const encryptionKey = Buffer.alloc(32, 63);
  const rest = createPostHogRestStartup({ db, encryptionKey, credentialCrypto: crypto, fetcher: fixture,
    env: { POSTHOG_REST_EU_CLIENT_ID: "matrix-eu", POSTHOG_REST_EU_CLIENT_SECRET: "client-secret" },
    redirectUri: "https://api.matrix.test/oauth/callback", assertAllowed: async () => {} });
  const mcpConsent = "https://oauth.posthog.com/oauth/authorize/?state=mcp-fixture";
  const inactiveManaged = { connect: vi.fn(async () => ({ url: mcpConsent })), call: vi.fn(), listConnections: async () => [], listAvailableActions: async () => [],
    listAvailableActionParams: async () => null, disconnect: vi.fn() };
  const oauth = { start: vi.fn(), complete: vi.fn() };
  const lifecycle = createManagedPresetLifecycle({ db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: vi.fn() },
    postHogRestOAuth: rest.oauth, postHogRestBroker: rest.broker, activatePreset: vi.fn(),
    decodeState: state => crypto.decryptCustomMcpOAuthState(state, encryptionKey) });
  const read = vi.fn().mockRejectedValue(new Error("Missing MCP projection"));
  const raw = new CustomMcpBroker({ db, encryptionKey, postHogRest: rest.core, removeManagedPreset: lifecycle.removeManagedPreset,
    projection: { upsert: vi.fn(), remove: vi.fn(), read } });
  const core = new CoreToolService({ broker: raw, approvals: db });
  try {
    let activeBroker: ManagedMcpPresetBroker | undefined;
    const routes = createIntegrationRoutes({ db, webhookSecret: "fixture-only", resolveUserId: async c => c.req.header("x-other-owner") === "true" ? "another" : owner.id,
      mcpPresetBroker: createDeferredManagedPresetBroker(() => activeBroker) });
    activeBroker = createManagedPresetRouter({ posthog_oauth: rest.broker.withManaged(inactiveManaged) });
    const available = await (await routes.request("/available")).json() as Array<{ id: string }>;
    expect(available.filter(entry => entry.id.startsWith("posthog")).map(entry => entry.id)).toEqual(["posthog_oauth"]);
    const connection = await routes.request("/connect", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "posthog_oauth" }) });
    expect(connection.status).toBe(200);
    const { url } = await connection.json();
    const choice = new URL(url);
    expect(choice.origin + choice.pathname).toBe("https://app.matrix-os.com/api/integrations/posthog/oauth/authorize");
    const path = `/posthog/oauth/authorize${choice.search}`;
    expect((await routes.request(path, { headers: { "x-other-owner": "true" } })).status).toBe(403);
    const page = await routes.request(path);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain('value="eu"');
    expect(html).not.toContain('value="us"');
    expect(html).toContain('value="mcp"');
    const proof = /name="proof" value="([A-Za-z0-9_-]+)"/.exec(html)?.[1];
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const select = (origin: string, method: string) => routes.request("/posthog/oauth/authorize", { method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ state: choice.searchParams.get("state")!, proof: proof!, method }) });
    expect((await select("https://external.test", "eu")).status).toBe(403);
    expect((await select(choice.origin, "us")).status).toBe(403);
    expect((await select(choice.origin, "mcp")).headers.get("location")).toBe(mcpConsent);
    expect(inactiveManaged.connect).toHaveBeenCalledExactlyOnceWith(owner.id, { id: "posthog_oauth" }, undefined);
    const authorized = await select(choice.origin, "eu");
    expect(authorized.status).toBe(303);
    const provider = new URL(authorized.headers.get("location")!);
    expect(provider.origin).toBe("https://eu.posthog.com");
    const { serverId } = await lifecycle.oauth.complete(provider.searchParams.get("state")!, "provider-code");
    expect(oauth.complete).not.toHaveBeenCalled();
    expect(await (await routes.request("/")).json()).toMatchObject([{ id: serverId, service: "posthog_oauth", status: "active" }]);
    const savedPage = { service: "posthog", action: "list_projects", label: "PostHog EU API", params: { limit: 25, offset: 25 } };
    const savedAccount = { service: "posthog", connectionId: serverId, accountLabel: "PostHog EU API", expectedEmail: null };
    for (const [path, binding] of [
      ["/call", { connectionId: serverId }],
      ["/read-call", { accountBinding: savedAccount, galleryImport: true }],
    ] as const) {
      const request = (body: Record<string, unknown>, headers?: Record<string, string>) => routes.request(path, {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ ...body, ...binding }),
      });
      const response = await request({ ...savedPage, params: { ...savedPage.params, offset: 0 } });
      expect(response.status, path).toBe(200);
      expect((await response.json()).data).toEqual({ count: 1, next: null, previous: null, results: [{ id: 7, organization }] });
      expect(fixture.mock.calls.at(-1)?.[0].toString()).toBe("https://eu.posthog.com/api/projects/7/");
      const providerCalls = fixture.mock.calls.length;
      const nextPage = await request(savedPage);
      expect(nextPage.status, path).toBe(200);
      expect((await nextPage.json()).data).toEqual({ count: 1, next: null,
        previous: "https://eu.posthog.com/api/projects/?limit=25&offset=0", results: [] });
      expect((await request({ ...savedPage, params: { ...savedPage.params, region: "us" } })).ok).toBe(false);
      expect((await request(savedPage, { "x-other-owner": "true" })).ok).toBe(false);
      expect(fixture).toHaveBeenCalledTimes(providerCalls);
    }
    const service = (await core.serviceSlugs(owner.id)).get(serverId)!;
    const caller = { userId: owner.id, actorId: "clerk_posthog_rest", externalClientId: "test-client", entryPoint: "external_mcp" as const };
    const call = { service, tool: "update_insight", arguments: { region: "eu", projectId: 7, insightId: 11, name: "Exact" } };
    const pending = await core.callTool(caller, call);
    expect(pending.status).toBe("pending_approval");
    if (pending.status !== "pending_approval") throw new Error("Expected PostHog REST owner approval");
    await db.decideExternalCustomMcpToolApproval({ userId: owner.id, approvalId: pending.approvalId, decision: "approve" });
    await expect(core.callTool(caller, { ...call, arguments: { ...call.arguments, region: "us" }, approvalId: pending.approvalId })).rejects.toThrow();
    await expect(core.callTool(caller, { ...call, arguments: { ...call.arguments, name: "Different" }, approvalId: pending.approvalId })).rejects.toThrow();
    expect(fixture).toHaveBeenCalledTimes(4);
    await expect(core.callTool(caller, { ...call, approvalId: pending.approvalId })).resolves.toMatchObject({ status: "ok" });
    await expect(core.callTool(caller, { ...call, approvalId: pending.approvalId })).rejects.toThrow();
    expect(fixture.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
    expect(inactiveManaged.call).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    await raw.removeForAccountDeletion(owner.id, serverId);
    expect(await db.getCustomMcpServerForBroker(serverId, owner.id)).toBeNull();
    expect(fixture.mock.calls.filter(([url]) => String(url) === "https://eu.posthog.com/oauth/revoke/")).toHaveLength(2);
  } finally {
    await raw.shutdown();
    await db.destroy();
  }
});
