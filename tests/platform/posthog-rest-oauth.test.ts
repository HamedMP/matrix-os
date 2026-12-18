import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import * as crypto from "../../packages/gateway/src/integrations/custom-mcp/crypto.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createDeferredManagedPresetBroker, createManagedPresetRouter } from "../../packages/platform/src/managed-preset-router.js";
import type { ManagedMcpPresetBroker } from "../../packages/platform/src/granola-preset-broker.js";
import { createPostHogRestBroker } from "../../packages/platform/src/posthog-rest-broker.js";
import { createPostHogRestOAuth, type PostHogRestRow, type PostHogRestStore } from "../../packages/platform/src/posthog-rest-oauth.js";

const owner = "10000000-0000-4000-8000-000000000001";
const stranger = "10000000-0000-4000-8000-000000000002";
const subject = "10000000-0000-4000-8000-000000000003";
const organization = "10000000-0000-4000-8000-000000000004";
const connectionId = "10000000-0000-4000-8000-000000000005";
const redirectUri = "https://api.matrix.test/oauth/callback";
const providerGrant = { access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600,
  token_type: "Bearer", scope: "openid project:read query:read insight:write", scoped_teams: [7],
  scoped_organizations: [organization], posthog_region: "eu" };

function fixture() {
  const row: PostHogRestRow & { enabled: boolean } = { id: connectionId, status: "auth_required", user_id: owner, revision: 1,
    preset_id: "posthog_rest_eu", url: "https://eu.posthog.com", auth_mode: "oauth", name: "PostHog EU API",
    encrypted_credentials: null, discovered_at: null, created_at: new Date("2026-11-30"), enabled: false };
  let deleted = false;
  let now = Date.parse("2026-12-01");
  const db: PostHogRestStore = {
    getCustomMcpServerForBroker: async (id, uid) => !deleted && id === connectionId && uid === owner ? { ...row } : null,
    getCustomMcpPresetForBroker: async (preset, uid) => !deleted && preset === row.preset_id && uid === owner ? { ...row } : null,
    createCustomMcpServer: async () => ({ id: connectionId, revision: row.revision }),
    updateCustomMcpServer: async (id, uid, revision, patch) => {
      if (deleted || id !== connectionId || uid !== owner || row.revision !== revision
        || row.encrypted_credentials !== patch.expectedEncryptedCredentials) return null;
      Object.assign(row, { revision: revision + 1, encrypted_credentials: patch.encryptedCredentials ?? row.encrypted_credentials,
        status: patch.status ?? row.status, discovered_at: patch.discoveredAt ?? row.discovered_at,
        enabled: patch.enabled ?? row.enabled, name: patch.name ?? row.name });
      return { id, revision: row.revision };
    },
    updateCustomMcpCredentialsIfCurrent: async (id, uid, revision, expected, encrypted) => {
      if (deleted || id !== connectionId || uid !== owner || revision !== row.revision || expected !== row.encrypted_credentials) return false;
      row.encrypted_credentials = encrypted;
      return true;
    },
    deleteCustomMcpServer: async () => { throw new Error("must delete under revision fence"); },
    deleteCustomMcpServerIfRevision: async (id, uid, revision) => {
      if (id !== connectionId || uid !== owner || revision !== row.revision) return false;
      deleted = true;
      return true;
    },
  };
  let grant = providerGrant;
  let currentSubject = subject;
  let blockRevocation = false;
  const fetcher = vi.fn<typeof fetch>(async url => {
    switch (new URL(String(url)).pathname) {
      case "/oauth/token/": return Response.json(grant);
      case "/oauth/userinfo/": return Response.json({ sub: currentSubject });
      case "/oauth/revoke/": return new Response(null, { status: blockRevocation ? 503 : 200 });
      case "/api/projects/7/": return Response.json({ id: 7, organization });
      case "/api/projects/7/insights/33/": return Response.json({ id: 33, name: "Updated" });
      default: throw new Error("Unexpected outbound request");
    }
  });
  const oauth = createPostHogRestOAuth({ db, redirectUri, credentialCrypto: crypto, encryptionKey: Buffer.alloc(32, 54),
    clients: { eu: { clientId: "eu-matrix-rest", clientSecret: "fixture-secret" } }, fetcher, now: () => now });
  const assertAllowed = vi.fn(async () => {});
  const broker = createPostHogRestBroker({ db, oauth, fetcher, assertAllowed });
  const start = async () => new URL(await oauth.start(owner, "eu"));
  const complete = async () => oauth.complete((await start()).searchParams.get("state")!, "provider-code");
  return { db, row, oauth, broker, start, complete, fetcher, assertAllowed,
    changeSubject: (next = stranger) => { currentSubject = next; },
    setGrant: (value: typeof providerGrant) => { grant = value; },
    advance: (elapsed: number) => { now += elapsed; },
    forbidRevocation: (block: boolean) => { blockRevocation = block; } };
}

describe("Matrix PostHog regional REST consent", () => {
  it.each(["/read-call", "/call"])("paginates an agent's explicitly labelled regional project list on %s", async path => {
    const f = fixture();
    const hosted = { id: "hosted", service: "posthog_oauth", account_label: "Hosted", account_email: null,
      scopes: ["project:read"], status: "active", connected_at: new Date(), last_used_at: null };
    const managed: ManagedMcpPresetBroker = {
      listAvailableActions: async () => [], listAvailableActionParams: async () => null,
      listConnections: async () => [hosted], disconnect: async () => false, call: vi.fn(), connect: vi.fn(),
    };
    const routes = createIntegrationRoutes({ db: {} as never, webhookSecret: "", resolveUserId: async () => owner,
      mcpPresetBroker: f.broker.withManaged(managed) });
    await f.complete();
    const label = "PostHog EU API";
    const request = (params: Record<string, number>) => routes.request(path, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "posthog_oauth", label, action: "list_projects", params }) });
    const first = await request({ limit: 1, offset: 0 });
    expect(first.status).toBe(200);
    expect((await first.json()).data.results).toEqual([{ id: 7, organization }]);
    expect(f.fetcher.mock.calls.at(-1)?.[0].toString()).toBe("https://eu.posthog.com/api/projects/7/");
    const next = await request({ limit: 1, offset: 1 });
    expect(next.status).toBe(200);
    expect((await next.json()).data.results).toEqual([]);
    const ownerCalls = f.fetcher.mock.calls.length;
    const accountBinding = { service: "posthog_oauth", connectionId, accountLabel: label, expectedEmail: null };
    const read = (body: Record<string, unknown>) => routes.request(path, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({
        service: "posthog_oauth", action: "list_projects", label, params: { limit: 1 }, ...body,
      }) });
    expect((await read({ service: "posthog" })).status).toBe(409);
    expect((await read({ params: { region: "eu" } })).status).toBe(409);
    expect((await read({ params: { limit: 101 } })).status).toBe(400);
    expect((await read({ label: hosted.account_label })).status).toBe(400);
    expect((await read({ label: "Unknown" })).ok).toBe(false);
    expect((await read({ connectionId: hosted.id })).ok).toBe(false);
    hosted.account_label = label;
    expect((await read({})).status).toBe(409);
    if (path === "/read-call") {
      expect((await read({ accountBinding, connectionId: stranger })).status).toBe(403);
      expect((await read({ action: "create_insight" })).status).toBe(403);
    }
    expect(f.fetcher.mock.calls.length).toBe(ownerCalls);
    expect(managed.call).not.toHaveBeenCalled();
  });

  it("uses regional PKCE and a one-use connection state", async () => {
    const f = fixture();
    const authorization = await f.start();
    expect(authorization.origin + authorization.pathname).toBe("https://eu.posthog.com/oauth/authorize/");
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("client_id")).toBe("eu-matrix-rest");
    const state = authorization.searchParams.get("state")!;
    const completions = await Promise.allSettled([f.oauth.complete(state, "provider-code"), f.oauth.complete(state, "provider-code")]);
    expect(completions.filter(outcome => outcome.status === "fulfilled")).toEqual([{ status: "fulfilled", value: { serverId: connectionId } }]);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = f.fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://eu.posthog.com/oauth/token/");
    const form = init?.body as URLSearchParams;
    expect(form.get("client_secret")).toBe("fixture-secret");
    expect(form.get("redirect_uri")).toBe(redirectUri);
    expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(authorization.searchParams.get("code_challenge"));
    expect(f.row.encrypted_credentials).not.toContain("access-token");
    expect(f.row.status).toBe("ready");
  });

  it("discovers authorized regional actions through the mounted deferred broker, even with no MCP account", async () => {
    const f = fixture();
    const mcpActions: Record<string, string[]> = {};
    const managed: ManagedMcpPresetBroker = {
      listActionCapabilities: vi.fn(async () => mcpActions),
      listAvailableActions: async () => Object.keys(mcpActions),
      listAvailableActionParams: async () => mcpActions,
      listConnections: async () => [], disconnect: async () => false, call: vi.fn(), connect: vi.fn(),
    };
    const broker = f.broker.withManaged(managed);
    const router = createManagedPresetRouter({ posthog_oauth: broker });
    const deferred = createDeferredManagedPresetBroker(() => router);
    const routes = createIntegrationRoutes({ db: {} as never, webhookSecret: "", resolveUserId: async () => owner, mcpPresetBroker: deferred });
    const actions = async (path: string, readOnly = false) => {
      const result = await routes.request(path, { headers: readOnly ? { "x-matrix-integration-read-scope": "read" } : {} });
      expect(result.status).toBe(200);
      return (await result.json()).find((entry: { id: string }) => entry.id === "posthog_oauth").actions;
    };
    expect(await actions("/agent-catalog")).toEqual({});
    await f.complete();
    const catalog = await actions("/agent-catalog");
    expect(Object.keys(catalog).sort()).toEqual(["create_insight", "get_insight", "list_insights", "list_projects", "query", "update_insight_metadata"]);
    expect(catalog.query.params).toMatchObject({ projectId: { required: true }, query: { required: true } });
    expect(catalog.list_projects.params).toMatchObject({
      limit: { type: "number", minimum: 1, maximum: 100 },
      offset: { type: "number", minimum: 0, maximum: 100000 },
    });
    for (const id of ["list_insights", "get_insight"]) {
      expect(catalog[id].params.projectId.description).toMatch(/required.*regional/i);
    }
    expect((await actions("/agent-catalog", true)).list_projects.params).toEqual(catalog.list_projects.params);
    expect(await actions("/available")).toEqual(catalog);
    expect(Object.keys(await actions("/agent-catalog", true)).sort()).toEqual(["get_insight", "list_insights", "list_projects", "query"]);
    expect(await deferred.listAvailableActions(stranger, "posthog_oauth")).toEqual([]);
    f.setGrant({ ...providerGrant, scope: "openid query:read" });
    await f.complete();
    expect(Object.keys(await actions("/agent-catalog"))).toEqual(["query"]);
    mcpActions.get_project = ["projectId"];
    expect(Object.keys(await actions("/agent-catalog")).sort()).toEqual(["get_project", "query"]);
    expect(await deferred.listAvailableActionParams(owner, "posthog_oauth")).toMatchObject({ get_project: ["projectId"], query: ["projectId", "query"] });
    expect(await broker.disconnect(owner, connectionId)).toBe(true);
    expect(Object.keys(await actions("/agent-catalog"))).toEqual(["get_project"]);
    mcpActions.list_projects = [];
    expect((await actions("/agent-catalog")).list_projects.params).toEqual({});
    expect(managed.listActionCapabilities).toHaveBeenCalledWith(owner, "posthog_oauth");
    expect(managed.call).not.toHaveBeenCalled();
  });

  it("binds a PostHog UUIDT subject exactly across reconnects with project-only access", async () => {
    const f = fixture();
    const projectGrant = { ...providerGrant, scoped_organizations: [] };
    f.changeSubject("019a9013-be20-0000-0674-904b5023c765");
    f.setGrant(projectGrant);
    await expect(f.complete()).resolves.toEqual({ serverId: connectionId });
    f.setGrant({ ...projectGrant, access_token: "renewed" });
    await expect(f.complete()).resolves.toEqual({ serverId: connectionId });
    f.changeSubject("019a9013-be20-0000-0674-904b5023c766");
    f.setGrant({ ...projectGrant, access_token: "other", refresh_token: "other-refresh" });
    await expect(f.complete()).rejects.toMatchObject({ code: "account_mismatch" });
    expect(await f.oauth.resolveGrant(owner, connectionId, "eu", f.row.revision)).toMatchObject({ accessToken: "renewed" });
  });

  it("preserves a UUIDT organization restriction when saving and reopening the encrypted grant", async () => {
    const f = fixture();
    const scoped = ["019a9013-be20-0001-f334-13fa01b43d90"];
    f.setGrant({ ...providerGrant, scoped_organizations: scoped });
    await expect(f.complete()).resolves.toEqual({ serverId: connectionId });
    expect(await f.oauth.resolveGrant(owner, connectionId, "eu", f.row.revision)).toMatchObject({ organizations: scoped });
  });

  it("refuses malformed external identifiers without enabling a grant", async () => {
    const f = fixture();
    f.changeSubject("not-a-user-id");
    await expect(f.complete()).rejects.toThrow();
    expect(f.row.enabled).toBe(false);
    f.changeSubject(subject);
    f.setGrant({ ...providerGrant, scoped_organizations: ["not-an-organization-id"] });
    await expect(f.complete()).rejects.toMatchObject({ code: "provider" });
    expect(f.row.enabled).toBe(false);
  });

  it("rejects tokens issued for a different region and prevents account switches at reconnect", async () => {
    const f = fixture();
    f.setGrant({ ...providerGrant, posthog_region: "us" });
    await expect(f.complete()).rejects.toMatchObject({ code: "rejected" });
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.setGrant(providerGrant);
    await f.complete();
    f.changeSubject();
    f.setGrant({ ...providerGrant, access_token: "new-access", refresh_token: "new-refresh" });
    await expect(f.complete()).rejects.toMatchObject({ code: "account_mismatch" });
    expect(f.row.status).toBe("ready");
    expect(await f.oauth.resolveGrant(owner, connectionId, "eu", f.row.revision)).toMatchObject({ accessToken: providerGrant.access_token });
  });

  it("refuses a stale owner, wrong region, or project outside the reported grant", async () => {
    const f = fixture();
    await f.complete();
    const call = { userId: owner, connectionId, actionId: "update_insight", params: { region: "eu", projectId: 7, insightId: 33, name: "Updated" } };
    f.fetcher.mockClear();
    await expect(f.broker.callApproved({ ...call, userId: stranger })).rejects.toMatchObject({ code: "forbidden" });
    await expect(f.broker.callApproved({ ...call, params: { ...call.params, region: "us" } })).rejects.toMatchObject({ code: "forbidden" });
    await expect(f.broker.callApproved({ ...call, params: { ...call.params, projectId: 8 } })).rejects.toMatchObject({ code: "forbidden" });
    expect(f.fetcher).not.toHaveBeenCalled();
    await expect(f.broker.callApproved(call, f.row.revision)).resolves.toEqual({ id: 33, name: "Updated" });
    expect(f.fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ["https://eu.posthog.com/api/projects/7/", "GET"], ["https://eu.posthog.com/api/projects/7/insights/33/", "PATCH"],
    ]);
  });

  it("requires reconnect when a refresh widens project scope and fences retryable provider revocation", async () => {
    const f = fixture();
    await f.complete();
    f.advance(60 * 60_000);
    f.setGrant({ ...providerGrant, access_token: "new-access", scoped_teams: [] });
    await expect(f.oauth.resolveGrant(owner, connectionId, "eu", f.row.revision)).rejects.toMatchObject({ code: "rejected" });
    expect(f.row.status).toBe("action_required");
    f.forbidRevocation(true);
    await expect(f.oauth.disconnect(owner, connectionId)).rejects.toMatchObject({ code: "provider" });
    expect(f.row.enabled).toBe(false);
    expect(f.row.encrypted_credentials).not.toBeNull();
    f.forbidRevocation(false);
    await expect(f.oauth.disconnect(owner, connectionId)).resolves.toBe(true);
    expect(await f.db.getCustomMcpServerForBroker(connectionId, owner)).toBeNull();
  });
});
