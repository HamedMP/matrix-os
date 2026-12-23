import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { hasCompletedIntegrationConnection, parseConnectedIntegrations } from "../../packages/contracts/src/integration-connections.js";
import * as credentialCrypto from "../../packages/gateway/src/integrations/custom-mcp/crypto.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { availableManagedActions, planManagedOAuthAction } from "../../packages/platform/src/managed-oauth-presets.js";
import { CoreToolService } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import type { CustomMcpServerProjection } from "../../packages/gateway/src/integrations/custom-mcp/types.js";
import posthogTools from "../platform/fixtures/posthog-mcp-schemas.json" with { type: "json" };
import { createFigmaOAuthManager } from "../../packages/platform/src/figma-oauth.js";
import { createFigmaPresetBroker } from "../../packages/platform/src/figma-preset-broker.js";
import { createManagedOAuthPresetBroker } from "../../packages/platform/src/managed-oauth-preset-broker.js";
import { createManagedPresetLifecycle } from "../../packages/platform/src/managed-preset-lifecycle.js";
import { createPlatformDb, type PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { CustomMcpBroker } from "../../packages/gateway/src/integrations/custom-mcp/broker.js";
import { CustomMcpOAuthManager } from "../../packages/gateway/src/integrations/custom-mcp/oauth.js";
import { RemoteMcpClient, type RemoteMcpRequest } from "../../packages/gateway/src/integrations/custom-mcp/client.js";
import { createCustomMcpRoutes } from "../../packages/gateway/src/integrations/custom-mcp/routes.js";
import { RegisteredMcpOAuthClients } from "../../packages/gateway/src/integrations/custom-mcp/catalog-presets.js";

// Checkpoint for spec 2691 layer 2: the platform Custom MCP routes, the real
// broker and OAuth manager, and fake vendor OAuth + MCP servers complete a
// preset DCR connect and a Matrix-owned registered-client connect.

const { decryptCustomMcpOAuthState } = credentialCrypto;
const GITHUB_SECRET = "matrix-github-oauth-app-secret";
const redirectUri = "https://api.matrix-os.com/api/mcp-servers/oauth/callback";
const figmaUrl = "https://mcp.figma.com/mcp";
const posthogUrl = "https://mcp.posthog.com/mcp";
const posthogIssuer = "https://oauth.posthog.com";
const validateUrl = async (url: string) => ({ url: new URL(url), address: "93.184.216.34", family: 4 as const });

/** Fake vendors: OAuth endpoints answer the broker's pinned requester; MCP endpoints answer the MCP client. */
class FakeVendors {
  readonly oauthCalls: string[] = [];
  readonly tokenOperations: Array<{ grantType?: string; token?: string }> = [];
  readonly toolCalls: Array<{ url: string; args: unknown }> = [];
  readonly issued = new Map<string, string>();
  private codes = new Map<string, string>();

  oauth = async (input: { method: string; url: string; body?: string; headers?: Record<string, string> }) => {
    this.oauthCalls.push(`${input.method} ${input.url}`);
    const url = new URL(input.url);
    if (url.href === "https://mcp.linear.app/.well-known/oauth-protected-resource/mcp") {
      return { status: 200, body: { resource: "https://mcp.linear.app/mcp", authorization_servers: ["https://mcp.linear.app"] } };
    }
    if (url.href === "https://mcp.linear.app/.well-known/oauth-authorization-server") {
      return { status: 200, body: { issuer: "https://mcp.linear.app", authorization_endpoint: "https://mcp.linear.app/authorize",
        token_endpoint: "https://mcp.linear.app/token", registration_endpoint: "https://mcp.linear.app/register",
        code_challenge_methods_supported: ["S256"] } };
    }
    if (url.href === "https://mcp.linear.app/register") return { status: 201, body: { client_id: "dcr-linear-client" } };
    if (url.href === "https://mcp.posthog.com/.well-known/oauth-protected-resource/mcp") {
      return { status: 200, body: { resource: posthogUrl, authorization_servers: [posthogIssuer],
        scopes_supported: ["project:read", "organization:read", "insight:read", "insight:write", ...Array.from({ length: 156 }, (_, index) => `tool_${index}:read`)] } };
    }
    if (url.href === `${posthogIssuer}/.well-known/oauth-authorization-server`) {
      return { status: 200, body: { issuer: posthogIssuer, authorization_endpoint: `${posthogIssuer}/oauth/authorize/`,
        token_endpoint: `${posthogIssuer}/oauth/token/`, registration_endpoint: `${posthogIssuer}/oauth/register/`,
        revocation_endpoint: `${posthogIssuer}/oauth/revoke/`, client_id_metadata_document_supported: true, token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"] } };
    }
    if (url.href === `${posthogIssuer}/oauth/register/`) {
      expect(JSON.parse(input.body!).redirect_uris).toEqual([redirectUri]);
      return { status: 201, body: { client_id: "dcr-posthog-client" } };
    }
    if (url.href === "https://mcp.figma.com/.well-known/oauth-protected-resource/mcp") {
      return { status: 200, body: { resource: figmaUrl, authorization_servers: ["https://api.figma.com"], scopes_supported: ["mcp:connect"] } };
    }
    if (url.href === "https://api.figma.com/.well-known/oauth-authorization-server") {
      return { status: 200, body: { issuer: "https://api.figma.com", authorization_endpoint: "https://www.figma.com/oauth/mcp",
        token_endpoint: "https://api.figma.com/v1/oauth/token", registration_endpoint: "https://api.figma.com/v1/oauth/mcp/register",
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"] } };
    }
    if (url.href === "https://api.figma.com/v1/oauth/mcp/register") return { status: 403, body: undefined };
    const fields = new URLSearchParams(input.body);
    if (url.href === "https://mcp.linear.app/token" && fields.get("client_id") === "dcr-linear-client") {
      return this.token("linear", fields.get("code"));
    }
    if (url.href === "https://github.com/login/oauth/access_token"
      && fields.get("client_id") === "gh-app" && fields.get("client_secret") === GITHUB_SECRET) {
      return this.token("github", fields.get("code"));
    }
    if (url.href === `${posthogIssuer}/oauth/token/` && fields.get("client_id") === "dcr-posthog-client") {
      if (fields.get("grant_type") === "refresh_token" && fields.get("refresh_token") === "posthog-refresh") {
        this.tokenOperations.push({ grantType: "refresh_token", token: "posthog-refresh" });
        this.issued.set("posthog", "posthog-rotated-token");
        return { status: 200, body: { access_token: "posthog-rotated-token", token_type: "Bearer",
          expires_in: 3600, refresh_token: "posthog-rotated-refresh" } };
      }
      return this.token("posthog", fields.get("code"));
    }
    if (url.href === `${posthogIssuer}/oauth/revoke/` && fields.get("client_id") === "dcr-posthog-client"
      && fields.get("token") === "posthog-rotated-refresh") {
      this.tokenOperations.push({ token: "posthog-rotated-refresh" });
      this.issued.delete("posthog");
      return { status: 200, body: undefined };
    }
    return { status: 401, body: undefined };
  };

  /** The user consents at the vendor's authorization page, which redirects with a code. */
  consent(authorizationUrl: string, vendor: string): { state: string; code: string } {
    const url = new URL(authorizationUrl);
    const code = `code-${vendor}`;
    this.codes.set(code, vendor);
    return { state: url.searchParams.get("state")!, code };
  }

  postHogCatalog?: unknown[];
  postHogAccount = "A";
  mcp = async (request: RemoteMcpRequest) => {
    const url = new URL(request.url);
    const vendor = url.origin === new URL(posthogUrl).origin ? "posthog" : request.url.includes("linear") ? "linear" : "github";
    const managedPostHog = vendor === "posthog" && url.searchParams.has("tools");
    const toolsMode = url.searchParams.get("mode") === "tools";
    const tool = managedPostHog ? toolsMode ? "projects-get" : "exec" : `${vendor}_list`;
    if (request.headers.authorization !== `Bearer ${this.issued.get(vendor)}`) return { status: 401, headers: {}, body: undefined };
    const body = request.body as { id?: number; method?: string; params?: unknown } | undefined;
    if (!body?.id) return { status: 202, headers: {}, body: undefined };
    if (body.method === "tools/call") {
      this.toolCalls.push({ url: request.url, args: body.params });
      return { status: 200, headers: {}, body: { jsonrpc: "2.0", id: body.id,
        result: { content: [{ type: "text", text: "Saved insight" }] } } };
    }
    const result = body.method === "initialize"
      ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: vendor, version: "1" } }
      : { tools: [{ name: tool, description: `List ${vendor} items`, inputSchema: { type: "object" } },
        ...(managedPostHog && toolsMode ? this.postHogCatalog ?? posthogTools : [])] };
    return { status: 200, headers: {}, body: { jsonrpc: "2.0", id: body.id, result } };
  };

  private token(vendor: string, code: string | null) {
    if (!code || this.codes.get(code) !== vendor) return { status: 400, body: undefined };
    this.codes.delete(code);
    const accessToken = vendor === "posthog" ? `posthog-${this.postHogAccount}-access` : `${vendor}-access-token`;
    this.issued.set(vendor, accessToken);
    return { status: 200, body: { access_token: accessToken, token_type: "Bearer", expires_in: 3600, refresh_token: `${vendor}-refresh` } };
  }
}

describe("preset connect through platform routes, broker, and fake vendors", () => {
  let db: PlatformDb;
  let vendors: FakeVendors;
  let app: ReturnType<typeof createCustomMcpRoutes>;
  let userId: string;
  let broker: CustomMcpBroker;
  let oauth: CustomMcpOAuthManager;
  let figmaOAuth: ReturnType<typeof createFigmaOAuthManager>;
  let now: Date;
  let savedProjection: CustomMcpServerProjection | null;
  let projectionFailure: "offline" | "lost_ack" | "partition" | "drop_after_push" | "reject_push" | undefined;
  const encryptionKey = Buffer.alloc(32, 9);

  beforeEach(async () => {
    db = createPlatformDb({ dialect: (await KyselyPGlite.create()).dialect });
    await db.migrate();
    userId = (await db.createUser({ clerkId: "member", handle: "member", displayName: "Member", email: "m@example.test", containerId: "member" })).id;
    vendors = new FakeVendors();
    savedProjection = null;
    projectionFailure = undefined;
    now = new Date();
    const registeredClients = RegisteredMcpOAuthClients.fromEnv({ MCP_OAUTH_GITHUB_CLIENT_ID: "gh-app", MCP_OAUTH_GITHUB_CLIENT_SECRET: GITHUB_SECRET });
    oauth = new CustomMcpOAuthManager({ db, encryptionKey, redirectUri, request: vendors.oauth, validateUrl, registeredClients, now: () => now });
    const figmaFetch: typeof fetch = async input => {
      expect(String(input)).toBe("https://api.figma.com/v1/oauth/token");
      return Response.json({ user_id_string: "999999999999999999", access_token: "figma-access-token",
        token_type: "Bearer", expires_in: 3600, refresh_token: "figma-refresh" });
    };
    figmaOAuth = createFigmaOAuthManager({ db, encryptionKey, credentialCrypto, redirectUri,
      clientId: "figma-app", clientSecret: "figma-secret", fetcher: figmaFetch });
    const figma = createFigmaPresetBroker({ db, oauth: figmaOAuth, fetcher: figmaFetch });
    broker = new CustomMcpBroker({ db, encryptionKey, validateUrl, now: () => now,
      projection: {
        upsert: async (_owner, row) => {
          if (projectionFailure === "offline" || projectionFailure === "reject_push") throw new Error("Owner unreachable");
          savedProjection = row;
          if (projectionFailure === "drop_after_push") projectionFailure = "partition";
          if (projectionFailure === "lost_ack" || projectionFailure === "partition") throw new Error("Response lost");
        },
        remove: async () => { savedProjection = null; },
        read: async (owner, id) => {
          if (projectionFailure === "offline" || projectionFailure === "partition") throw new Error("Owner unreachable");
          return owner === userId && savedProjection?.id === id ? savedProjection : null;
        },
      },
      postHogCore: { availableManagedActions, planManagedOAuthAction },
      figmaRest: { configured: figmaOAuth.configured, call: figma.callApproved },
      client: new RemoteMcpClient({ requester: vendors.mcp }),
      resolveOAuthAuthorization: (owner, row) => oauth.resolveAuthorization(owner, row),
      revokeOAuth: credential => oauth.revoke(credential) });
    app = createCustomMcpRoutes({ broker, oauth, catalog: registeredClients, resolveUserId: async () => userId });
  });
  afterEach(async () => {
    await broker.shutdown();
    await db.destroy();
  });

  const post = (path: string, body: unknown = {}) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });

  async function connectPreset(catalogId: string) {
    const catalog = await (await app.request("/catalog")).json() as { presets: Array<{ id: string }> };
    expect(catalog.presets.map(preset => preset.id)).toContain(catalogId);
    const created = await post("/", { catalogId });
    expect(created.status).toBe(201);
    const server = await created.json() as { id: string; status: string; authMode: string };
    expect(server).toMatchObject({ status: "auth_required", authMode: "oauth" });
    const connect = await post(`/${server.id}/connect`);
    expect(connect.status).toBe(200);
    const { url } = await connect.json() as { url: string };
    const { state, code } = vendors.consent(url, catalogId);
    const callback = await app.request(`/oauth/callback?state=${encodeURIComponent(state)}&code=${code}`);
    expect(callback.status).toBe(200);
    const discovered = await post(`/${server.id}/discover`);
    expect(discovered.status).toBe(200);
    return { authorizationUrl: new URL(url), server: await discovered.json() as { status: string; tools: Array<{ name: string }> } };
  }

  it("(a) connects a DCR preset end to end", async () => {
    const { authorizationUrl, server } = await connectPreset("linear");
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe("https://mcp.linear.app/authorize");
    expect(authorizationUrl.searchParams.get("client_id")).toBe("dcr-linear-client");
    expect(server).toMatchObject({ status: "ready", tools: [{ name: "linear_list" }] });
    expect(vendors.oauthCalls).toContain("POST https://mcp.linear.app/register");
  });

  it("(b) connects a registered-client preset with the Matrix-owned app and pinned endpoints", async () => {
    const { authorizationUrl, server } = await connectPreset("github");
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(authorizationUrl.searchParams.get("client_id")).toBe("gh-app");
    expect(server).toMatchObject({ status: "ready", tools: [{ name: "github_list" }] });
    expect(vendors.oauthCalls).toEqual(["POST https://github.com/login/oauth/access_token"]);
    const listed = await (await app.request("/")).text();
    expect(listed).not.toContain(GITHUB_SECRET);
    expect(listed).not.toContain("github-access-token");
  });

  it("keeps the original PostHog grant until a one-use replacement and its tools are both ready", async () => {
    const connector = createManagedOAuthPresetBroker({ broker, oauth });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const begin = async () => {
      const response = await connector.connect(userId, { id: "posthog_oauth" });
      const { state, code } = vendors.consent(response.url, "posthog");
      return (value = code) => lifecycle.oauth.complete(state, value);
    };
    const { serverId } = await (await begin())();
    const current = async () => (await db.getCustomMcpServerForBroker(serverId, userId))!;
    const original = await current();
    const authority = await broker.getPresetWriteAuthorization(userId, "posthog_oauth");
    const stillUsable = async () => {
      const row = await current();
      expect(row).toMatchObject({ status: "ready", enabled: true, revision: original.revision, url: original.url });
      expect(await broker.getPresetWriteAuthorization(userId, "posthog_oauth")).toEqual(authority);
      expect(await oauth.resolveAuthorization(userId, row)).toMatch(/^Bearer /);
    };
    const abandoned = await begin();
    await stillUsable();
    const rejected = await begin();
    await expect(abandoned()).rejects.toThrow();
    await expect(rejected("bad-code")).rejects.toThrow();
    await expect(rejected()).rejects.toThrow();
    await stillUsable();
    const unavailable = await begin();
    const failDiscovery = vi.spyOn(RemoteMcpClient.prototype, "discover").mockRejectedValueOnce(new Error("No tools"));
    try {
      await expect(unavailable()).rejects.toThrow("No tools");
    } finally {
      failDiscovery.mockRestore();
    }
    await stillUsable();
    const offline = await begin();
    const originalProjection = savedProjection;
    projectionFailure = "offline";
    await expect(offline()).rejects.toThrow();
    // A failed recovery probe must not hide the original connection from Settings.
    await expect(broker.getPreset(userId, "posthog_oauth")).resolves.toMatchObject({ id: serverId, revision: original.revision });
    projectionFailure = undefined;
    await expect(offline()).rejects.toThrow();
    await stillUsable();
    expect(savedProjection).toEqual(originalProjection);
    expect((await current()).discovered_at).toEqual(original.discovered_at);
    // A second consent can start after the token exchange and before the
    // first tool catalog returns. Only that second state can still commit.
    const stale = await begin();
    let finish: Awaited<ReturnType<typeof begin>> | undefined;
    const discover = RemoteMcpClient.prototype.discover;
    const slow = vi.spyOn(RemoteMcpClient.prototype, "discover").mockImplementationOnce(
      async function (this: RemoteMcpClient, ...args) {
        finish = await begin();
        return discover.apply(this, args);
      });
    try {
      await expect(stale()).rejects.toMatchObject({ code: "conflict" });
    } finally {
      slow.mockRestore();
    }
    await stillUsable();
    if (!finish) throw new Error("Replacement consent did not start");
    // The owner persisted the exact candidate but its response never arrived.
    projectionFailure = "lost_ack";
    await finish();
    projectionFailure = undefined;
    expect(savedProjection).toMatchObject({ id: serverId, revision: original.revision + 1 });
    await expect(finish()).rejects.toThrow();
    expect((await current()).revision).toBe(original.revision + 1);

    // A later authorization can open before a lost push is reconciled.
    // Repair keeps that state valid exactly once for the unchanged grant.
    const interrupted = await begin();
    projectionFailure = "partition";
    await expect(interrupted()).rejects.toThrow();
    const next = await begin();
    projectionFailure = undefined;
    expect((await broker.getPreset(userId, "posthog_oauth"))?.revision).toBe(original.revision + 2);
    await next();
    await expect(next()).rejects.toThrow();
    expect((await current()).revision).toBe(original.revision + 3);
  });

  it("preserves the installed PostHog policy when reconnect discovery fails and upgrades only on success", async () => {
    const connector = createManagedOAuthPresetBroker({ broker, oauth });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const authorize = async () => {
      const consent = await connector.connect(userId, { id: "posthog_oauth" });
      const { state, code } = vendors.consent(consent.url, "posthog");
      return lifecycle.oauth.complete(state, code);
    };
    const { serverId } = await authorize();
    const installed = (await db.getCustomMcpServerForBroker(serverId, userId))!;
    const legacy = "https://mcp.posthog.com/mcp?tools=projects-get,project-get,insights-list,insight-get,insight-update";
    await db.updateCustomMcpServer(serverId, userId, installed.revision, { url: legacy });
    const original = await db.getCustomMcpServerForBroker(serverId, userId);
    const offline = new CustomMcpOAuthManager({ db, encryptionKey, redirectUri, validateUrl,
      request: async () => { throw new Error("Discovery unavailable"); } });
    const retry = createManagedOAuthPresetBroker({ broker, oauth: offline });
    await expect(retry.connect(userId, { id: "posthog_oauth" })).rejects.toThrow("Discovery unavailable");
    expect(await db.getCustomMcpServerForBroker(serverId, userId)).toEqual(original);
    expect((await connector.listConnections(userId))[0]).toMatchObject({ status: "active" });
    await authorize();
    const updated = (await db.getCustomMcpServerForBroker(serverId, userId))!;
    expect(updated).toMatchObject({ enabled: true, status: "ready", url: installed.url });
    expect(updated.revision).toBeGreaterThan(original!.revision);
  });

  it("connects PostHog with read scopes even when the provider advertises 160 scopes", async () => {
    const { authorizationUrl, server } = await connectPreset("posthog");
    expect(authorizationUrl.href).toMatch(/^https:\/\/oauth\.posthog\.com\/oauth\/authorize\//);
    expect(authorizationUrl.searchParams.get("scope")).toBe("project:read organization:read insight:read");
    expect(server).toMatchObject({ status: "ready", tools: [{ name: "posthog_list" }] });
  });

  function hostedPostHog() {
    const connector = createManagedOAuthPresetBroker({ broker, oauth: {
      start: (owner, serverId, options) => oauth.start(owner, serverId, options),
      refresh: (owner, serverId, revision) => broker.refreshManagedOAuthPreset(owner, serverId, revision),
    } });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => userId, mcpPresetBroker: connector });
    const startConsent = async () => {
      const start = await routes.request("/connect", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ service: "posthog_oauth" }) });
      expect(start.status).toBe(200);
      const { state, code } = vendors.consent((await start.json()).url, "posthog");
      return (provided = code) => lifecycle.oauth.complete(state, provided);
    };
    const authorize = async () => (await startConsent())();
    const send = (path: string, body: unknown) => routes.request(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const query = { kind: "TrendsQuery", dateRange: { date_from: "2026-11-01", date_to: "2026-11-02" },
      series: [{ kind: "EventsNode", event: "$pageview" }] };
    const read = (connectionId: string) => send("/read-call", { service: "posthog", action: "query", label: "PostHog",
      accountBinding: { connectionId, service: "posthog", accountLabel: "PostHog", expectedEmail: null },
      params: { projectId: 29, query } });
    const write = (connectionId: string) => send("/call", { service: "posthog", action: "create_insight", connectionId,
      params: { projectId: 29, name: "Views", query: { kind: "InsightVizNode", source: query } } });
    return { routes, startConsent, authorize, read, write };
  }

  it.each(["offline", "partition"] as const)("keeps the saved account usable after an owner %s during reconsent", async failure => {
    const { routes, authorize, read, write } = hostedPostHog();
    await authorize();
    const inventory = async () => parseConnectedIntegrations(await (await routes.request("/")).json());
    const before = await inventory();
    const oldId = before[0]!.id;
    const oldGrant = vendors.issued.get("posthog")!;
    vendors.postHogAccount = "B";
    const originalPolicy = savedProjection!;
    vendors.postHogCatalog = posthogTools.filter(tool => tool.name !== "insight-create");
    projectionFailure = failure;
    await expect(authorize()).rejects.toThrow();
    projectionFailure = undefined;
    // The provider fixture accepts only A again. B's code exchange did succeed.
    expect(vendors.issued.get("posthog")).not.toBe(oldGrant);
    vendors.issued.set("posthog", oldGrant);
    expect(savedProjection!.revision).toBe(originalPolicy.revision + (failure === "partition" ? 1 : 0));
    if (failure === "partition") {
      const staged = savedProjection!;
      // An unrelated policy at the same future revision is not ours to repair.
      savedProjection = { ...staged, tools: [] };
      expect((await read(oldId)).ok).toBe(false);
      expect(savedProjection.tools).toEqual([]);
      expect(vendors.toolCalls).toEqual([]);
      savedProjection = staged;
    }
    expect((await read(oldId)).status).toBe(200);
    expect(savedProjection).toEqual({ ...originalPolicy, revision: savedProjection!.revision });
    expect(await inventory()).toEqual(before);
    expect((await write(oldId)).status).toBe(200);
    expect(vendors.toolCalls).toHaveLength(2);
  });

  it.each(["second outage", "abandoned", "expired", "completed", "another failed grant", "push rejected"] as const)(
    "reconciles interrupted hosted PostHog recovery after %s", async scenario => {
      const { routes, authorize, startConsent, read, write } = hostedPostHog();
      const { serverId } = await authorize();
      const inventory = async () => parseConnectedIntegrations(await (await routes.request("/")).json());
      const before = await inventory();
      const oldId = before[0]!.id;
      const original = savedProjection!;
      const oldGrant = vendors.issued.get("posthog")!;
      vendors.postHogAccount = "B";
      vendors.postHogCatalog = posthogTools.filter(tool => tool.name !== "insight-create");
      projectionFailure = "partition";
      await expect(authorize()).rejects.toThrow();
      expect(savedProjection!.tools).not.toEqual(original.tools);
      const restored = { ...original, revision: original.revision + 1 };
      projectionFailure = "offline";
      if (scenario === "second outage") {
        projectionFailure = "drop_after_push";
        await inventory();
        expect((await db.getCustomMcpServerForBroker(serverId, userId))!.revision).toBe(original.revision);
        expect(savedProjection).toEqual(restored);
      }
      const consent = scenario === "second outage" ? undefined : await startConsent();
      if (scenario === "expired") now = new Date(now.getTime() + 11 * 60_000);
      if (scenario === "another failed grant" || scenario === "push rejected") {
        if (scenario === "push rejected") projectionFailure = "reject_push";
        vendors.postHogCatalog = [];
        await expect(consent!()).rejects.toThrow();
      }
      projectionFailure = undefined;
      vendors.issued.set("posthog", oldGrant);
      expect((await read(oldId)).status).toBe(200);
      expect((await write(oldId)).status).toBe(200);
      expect(await inventory()).toEqual(before);
      expect(savedProjection).toEqual(restored);
      expect((await db.getCustomMcpServerForBroker(serverId, userId))!.revision).toBe(restored.revision);
      if (scenario === "expired") await expect(consent!()).rejects.toThrow();
      if (scenario === "completed") {
        await consent!();
        await expect(consent!()).rejects.toThrow();
        expect((await inventory())[0]!.id).not.toBe(oldId);
        expect((await read(oldId)).status).toBe(403);
      }
    });

  it("reports hosted PostHog reconnect while requiring saved reads and writes to rebind to the new grant", async () => {
    const { routes, authorize, read, write } = hostedPostHog();
    const first = await authorize();
    const before = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(before).toMatchObject([{ id: first.serverId, service: "posthog_oauth", status: "active" }]);
    const previousId = before[0]!.id;
    expect((await read(previousId)).status).toBe(200);
    expect((await write(previousId)).status).toBe(200);
    expect(vendors.toolCalls).toHaveLength(2);

    vendors.postHogAccount = "B";
    const second = await authorize();
    expect(second.serverId).toBe(first.serverId);
    const after = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(hasCompletedIntegrationConnection(before, "posthog_oauth", after)).toBe(true);
    for (const response of [await read(previousId), await write(previousId)]) {
      expect.soft(response.status).toBe(403);
      expect.soft(await response.json()).toMatchObject({ code: "integration_rebind_required" });
    }
    expect(vendors.toolCalls).toHaveLength(2);
    const currentId = after[0]!.id;
    expect(currentId).not.toBe(previousId);
    expect((await routes.request(`/${previousId}/refresh`, { method: "POST" })).status).toBe(404);
    expect((await routes.request(`/${previousId}`, { method: "DELETE" })).status).toBe(404);
    expect((await routes.request(`/${currentId}/status`)).status).toBe(200);
    expect((await read(currentId)).status).toBe(200);
    expect((await write(currentId)).status).toBe(200);
    now = new Date(now.getTime() + 3_600_000);
    expect((await routes.request(`/${currentId}/refresh`, { method: "POST" })).status).toBe(200);
    expect(vendors.tokenOperations.map(item => item.grantType)).toEqual(["refresh_token"]);
    expect((await read(currentId)).status).toBe(200);
    expect(vendors.toolCalls).toHaveLength(5);
    expect(vendors.toolCalls.every(call => new URL(call.url).searchParams.get("project_id") === "29")).toBe(true);
    expect((await routes.request(`/${currentId}`, { method: "DELETE" })).status).toBe(200);
    expect(await (await routes.request("/")).json()).toEqual([]);
  });

  it("refuses a saved hosted PostHog write when another grant wins after selection and before dispatch", async () => {
    const { authorize, write } = hostedPostHog();
    const first = await authorize();
    const dispatch = broker.callManagedPresetTool.bind(broker);
    let replacementId: string | undefined;
    const intercepted = vi.spyOn(broker, "callManagedPresetTool").mockImplementationOnce(async input => {
      vendors.postHogAccount = "B";
      replacementId = (await authorize()).serverId;
      return dispatch(input);
    });
    const response = await write(first.serverId);
    expect(intercepted).toHaveBeenCalledOnce();
    expect(replacementId).toBe(first.serverId);
    expect(response.ok).toBe(false);
    expect(vendors.toolCalls).toEqual([]);
  });

  it.each(["refresh", "disconnect"])("fences a stale hosted PostHog %s racing same-account reconsent", async operation => {
    const { routes, startConsent, authorize, read } = hostedPostHog();
    const first = await authorize();
    vendors.postHogAccount = "B";
    const failed = await startConsent();
    await expect(failed("invalid-code")).rejects.toThrow();
    await authorize();
    const inventory = async () => parseConnectedIntegrations(await (await routes.request("/")).json());
    const before = await inventory();
    const oldId = before[0]!.id;
    expect(oldId).not.toBe(first.serverId);
    let replacementId: string | undefined;
    const reauthorize = async () => { replacementId = (await authorize()).serverId; };
    if (operation === "refresh") {
      const refresh = broker.refreshManagedOAuthPreset.bind(broker);
      vi.spyOn(broker, "refreshManagedOAuthPreset").mockImplementationOnce(async (...args) => {
        await reauthorize();
        return refresh(...args);
      });
    } else {
      const remove = broker.remove.bind(broker);
      vi.spyOn(broker, "remove").mockImplementationOnce(async (...args) => {
        await reauthorize();
        return remove(...args);
      });
    }
    const response = operation === "refresh" ? await routes.request(`/${oldId}/refresh`, { method: "POST" })
      : await routes.request(`/${oldId}`, { method: "DELETE" });
    expect(replacementId).toBe(first.serverId);
    expect(response.ok).toBe(false);
    await expect(failed()).rejects.toThrow();
    const after = await inventory();
    expect(hasCompletedIntegrationConnection(before, "posthog_oauth", after)).toBe(true);
    expect(after[0]!.id).not.toBe(oldId);
    expect((await read(oldId)).status).toBe(403);
    expect((await read(after[0]!.id)).status).toBe(200);
    expect(vendors.toolCalls).toHaveLength(1);
  });

  it("activates managed PostHog with a large trends schema and plans a project-bound Core read", async () => {
    const trendsTool = posthogTools.find(tool => tool.name === "query-trends")!;
    const schema = { ...trendsTool.inputSchema, description: "", required: ["series", "context"],
      properties: { ...trendsTool.inputSchema.properties, context: { type: "string" } } };
    schema.description = "x".repeat(53_584 - Buffer.byteLength(JSON.stringify(schema)));
    expect(Buffer.byteLength(JSON.stringify(schema))).toBe(53_584);
    vendors.postHogCatalog = [{ name: trendsTool.name, inputSchema: schema }];
    const connector = createManagedOAuthPresetBroker({ broker, oauth });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const consent = await connector.connect(userId, { id: "posthog_oauth" });
    const { state, code } = vendors.consent(consent.url, "posthog");
    const routes = createCustomMcpRoutes({ broker, oauth: lifecycle.oauth, resolveUserId: async () => userId });
    const callback = await routes.request(`/oauth/callback?state=${encodeURIComponent(state)}&code=${code}`);
    expect(callback.status).toBe(200);
    const { serverId } = await callback.json();
    const row = await db.getCustomMcpServerForBroker(serverId, userId);
    expect(row).toMatchObject({ status: "ready", enabled: true });
    expect(row?.tools.find(tool => tool.name === trendsTool.name)?.inputSchema).toEqual(schema);
    const core = new CoreToolService({ broker, approvals: db });
    const [service] = await core.listServices(userId);
    const query = { kind: "TrendsQuery", dateRange: { date_from: "2026-11-01", date_to: "2026-11-02" },
      series: [{ kind: "EventsNode", event: "$pageview" }] };
    const caller = { userId, actorId: "member", externalClientId: "analytics-client", entryPoint: "external_mcp" as const };
    const result = await core.callTool(caller, { service: service!.service, tool: "query", arguments: { projectId: 23, query } });
    expect(result.status).toBe("ok");
    expect(vendors.toolCalls).toEqual([{ url: expect.stringContaining("project_id=23"),
      args: { name: "query-trends", arguments: { ...query, context: "Run a bounded read-only event trends query" } } }]);
  });

  it("refreshes and revokes the exact managed PostHog grant with Pipedream unavailable", async () => {
    const connector = createManagedOAuthPresetBroker({ broker, oauth: {
      start: (owner, serverId, options) => oauth.start(owner, serverId, options),
      refresh: (owner, serverId) => broker.refreshManagedOAuthPreset(owner, serverId),
    } });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => userId, mcpPresetBroker: connector });
    const consent = await connector.connect(userId, { id: "posthog_oauth" });
    const { state, code } = vendors.consent(consent.url, "posthog");
    const { serverId } = await lifecycle.oauth.complete(state, code);
    now = new Date(now.getTime() + 3_600_000);
    const refresh = await routes.request(`/${serverId}/refresh`, { method: "POST" });
    expect(await refresh.json()).toEqual({ id: serverId, status: "active", service: "posthog_oauth" });
    expect(vendors.tokenOperations).toEqual([{ grantType: "refresh_token", token: "posthog-refresh" }]);
    expect((await routes.request(`/${serverId}`, { method: "DELETE" })).status).toBe(200);
    expect(vendors.tokenOperations).toEqual([{ grantType: "refresh_token", token: "posthog-refresh" }, { token: "posthog-rotated-refresh" }]);
    expect(await (await routes.request("/")).json()).toEqual([]);
  });

  it("uses the native PostHog account and revision-bound approval for Core analytics actions", async () => {
    const connector = createManagedOAuthPresetBroker({ broker, oauth });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const consent = await connector.connect(userId, { id: "posthog_oauth" });
    const { state, code } = vendors.consent(consent.url, "posthog");
    const { serverId } = await lifecycle.oauth.complete(state, code);
    const figmaConsent = new URL(await figmaOAuth.start(userId));
    const figma = await figmaOAuth.complete(figmaConsent.searchParams.get("state")!, "figma-code");
    const core = new CoreToolService({ broker, approvals: db });
    const listed = await core.listServices(userId);
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining([
      expect.objectContaining({ serverId, name: "PostHog", status: "ready" }),
      expect.objectContaining({ serverId: figma.serverId, name: "Figma", status: "ready" }),
    ]));
    const service = listed.find(entry => entry.serverId === serverId)!.service;
    const ownerRoutes = createCustomMcpRoutes({ broker, ownerApprovals: db, resolveUserId: async () => userId,
      coreServiceSlugs: owner => core.serviceSlugs(owner) });
    const caller = { userId, actorId: "member", externalClientId: "analytics-client", entryPoint: "external_mcp" as const };
    const trends = { kind: "TrendsQuery", dateRange: { date_from: "2026-11-01", date_to: "2026-11-02" },
      series: [{ kind: "EventsNode", event: "$pageview" }] };
    const write = { service, tool: "create_insight", arguments: { projectId: 23, name: "Views", query: { kind: "InsightVizNode", source: trends } } };
    const pending = await core.callTool(caller, write);
    expect(pending.status).toBe("pending_approval");
    if (pending.status !== "pending_approval") throw new Error("Expected PostHog write approval");
    expect(vendors.toolCalls).toEqual([]);
    const approval = await ownerRoutes.request(`/core/external-approvals/${pending.approvalId}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "approve" }),
    });
    expect(await approval.json()).toEqual({ status: "approved" });
    await expect(core.callTool(caller, { ...write, arguments: { ...write.arguments, projectId: 42 }, approvalId: pending.approvalId })).rejects.toMatchObject({ code: "forbidden" });
    expect(vendors.toolCalls).toEqual([]);
    await expect(core.callTool(caller, { ...write, approvalId: pending.approvalId })).resolves.toMatchObject({ status: "ok" });
    await expect(core.callTool(caller, { ...write, approvalId: pending.approvalId })).rejects.toMatchObject({ code: "forbidden" });
    expect(vendors.toolCalls).toEqual([{ url: expect.stringContaining("project_id=23"), args: { name: "insight-create",
      arguments: { name: "Views", query: write.arguments.query } } }]);
    const stale = await core.callTool(caller, write);
    if (stale.status !== "pending_approval") throw new Error("Expected PostHog write approval");
    const reauthorization = await connector.connect(userId, { id: "posthog_oauth" });
    const replacement = vendors.consent(reauthorization.url, "posthog");
    expect((await lifecycle.oauth.complete(replacement.state, replacement.code)).serverId).toBe(serverId);
    expect(await db.decideExternalCustomMcpToolApproval({ userId, approvalId: stale.approvalId, decision: "approve" })).toBe(null);
    expect(vendors.toolCalls).toHaveLength(1);
  });

  it("withholds the Figma preset while Matrix needs provider approval", async () => {
    const catalog = await (await app.request("/catalog")).json() as { presets: Array<{ id: string }> };
    expect(catalog.presets.map(preset => preset.id)).not.toContain("figma");
    expect((await post("/", { catalogId: "figma" })).status).toBe(400);
    expect(vendors.oauthCalls).toEqual([]);
  });

  it("shows setup required for an existing Figma URL without attempting client registration", async () => {
    const created = await post("/", { name: "Figma", url: figmaUrl, authMode: "oauth" });
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const connect = await post(`/${id}/connect`);
    expect(connect.status).toBe(409);
    expect(await connect.json()).toMatchObject({ code: "oauth_client_approval_required" });
    expect(vendors.oauthCalls).not.toContain("POST https://api.figma.com/v1/oauth/mcp/register");
    expect(await (await app.request(`/${id}`)).json()).toMatchObject({ status: "auth_required", tools: [] });
  });
});
