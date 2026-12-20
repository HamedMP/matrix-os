import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { hasCompletedIntegrationConnection, parseConnectedIntegrations } from "../../packages/contracts/src/integration-connections.js";
import { decryptCustomMcpOAuthState } from "../../packages/gateway/src/integrations/custom-mcp/crypto.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createManagedOAuthPresetBroker } from "../../packages/platform/src/managed-oauth-preset-broker.js";
import { createManagedPresetLifecycle } from "../../packages/platform/src/managed-preset-lifecycle.js";
import { createPlatformDb, type PlatformDb } from "../../packages/gateway/src/platform-db.js";
import type { CustomMcpServerProjection } from "../../packages/gateway/src/integrations/custom-mcp/types.js";
import { CustomMcpBroker } from "../../packages/gateway/src/integrations/custom-mcp/broker.js";
import { CustomMcpOAuthManager } from "../../packages/gateway/src/integrations/custom-mcp/oauth.js";
import { RemoteMcpClient, type RemoteMcpRequest } from "../../packages/gateway/src/integrations/custom-mcp/client.js";
import { createCustomMcpRoutes } from "../../packages/gateway/src/integrations/custom-mcp/routes.js";
import { RegisteredMcpOAuthClients } from "../../packages/gateway/src/integrations/custom-mcp/catalog-presets.js";

// Checkpoint for spec 2691 layer 2: the platform Custom MCP routes, the real
// broker and OAuth manager, and fake vendor OAuth + MCP servers complete a
// preset DCR connect and a Matrix-owned registered-client connect.

const GITHUB_SECRET = "matrix-github-oauth-app-secret";
const redirectUri = "https://api.matrix-os.com/api/mcp-servers/oauth/callback";
const figmaUrl = "https://mcp.figma.com/mcp";
const posthogUrl = "https://mcp.posthog.com/mcp";
const posthogIssuer = "https://oauth.posthog.com";
const validateUrl = async (url: string) => ({ url: new URL(url), address: "93.184.216.34", family: 4 as const });

/** Fake vendors: OAuth endpoints answer the broker's pinned requester; MCP endpoints answer the MCP client. */
class FakeVendors {
  readonly oauthCalls: string[] = [];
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
        client_id_metadata_document_supported: true, token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"] } };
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
      return this.token("posthog", fields.get("code"));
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
  mcp = async (request: RemoteMcpRequest) => {
    const url = new URL(request.url);
    const vendor = url.origin === new URL(posthogUrl).origin ? "posthog" : request.url.includes("linear") ? "linear" : "github";
    const tool = vendor === "posthog" && url.searchParams.has("tools") ? "projects-get" : `${vendor}_list`;
    if (request.headers.authorization !== `Bearer ${this.issued.get(vendor)}`) return { status: 401, headers: {}, body: undefined };
    const body = request.body as { id?: number; method?: string } | undefined;
    if (!body?.id) return { status: 202, headers: {}, body: undefined };
    const result = body.method === "initialize"
      ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: vendor, version: "1" } }
      : { tools: [{ name: tool, description: `List ${vendor} items`, inputSchema: { type: "object" } },
        ...(vendor === "posthog" && url.searchParams.has("tools") ? this.postHogCatalog ?? [] : [])] };
    return { status: 200, headers: {}, body: { jsonrpc: "2.0", id: body.id, result } };
  };

  private token(vendor: string, code: string | null) {
    if (!code || this.codes.get(code) !== vendor) return { status: 400, body: undefined };
    this.codes.delete(code);
    const accessToken = `${vendor}-access-token`;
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
    oauth = new CustomMcpOAuthManager({ db, encryptionKey, redirectUri, request: vendors.oauth, validateUrl, registeredClients });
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
      client: new RemoteMcpClient({ requester: vendors.mcp }),
      resolveOAuthAuthorization: (owner, row) => oauth.resolveAuthorization(owner, row) });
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

  it("activates a managed PostHog account with its large trends definition", async () => {
    const schema = { type: "object", properties: {}, description: "" };
    schema.description = "x".repeat(53_584 - Buffer.byteLength(JSON.stringify(schema)));
    vendors.postHogCatalog = [{ name: "query-trends", inputSchema: schema }];
    const connector = createManagedOAuthPresetBroker({ broker, oauth });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const consent = await connector.connect(userId, { id: "posthog_oauth" });
    const { state, code } = vendors.consent(consent.url, "posthog");
    const { serverId } = await lifecycle.oauth.complete(state, code);
    const row = await db.getCustomMcpServerForBroker(serverId, userId);
    expect(row).toMatchObject({ status: "ready", enabled: true });
    expect(row?.tools.find(tool => tool.name === "query-trends")?.inputSchema).toEqual(schema);
  });

  it("reports a managed PostHog reconnect that finishes between inventory polls", async () => {
    const connector = createManagedOAuthPresetBroker({ broker, oauth });
    const lifecycle = createManagedPresetLifecycle({
      db, oauth, bokioOAuth: oauth, bokioBroker: { disconnect: async () => false },
      activatePreset: input => broker.activatePreset(input),
      decodeState: state => decryptCustomMcpOAuthState(state, encryptionKey),
    });
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => userId, mcpPresetBroker: connector });
    const authorize = async () => {
      const start = await routes.request("/connect", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ service: "posthog_oauth" }) });
      expect(start.status).toBe(200);
      const { state, code } = vendors.consent((await start.json()).url, "posthog");
      return lifecycle.oauth.complete(state, code);
    };
    const first = await authorize();
    const before = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(before).toMatchObject([{ id: first.serverId, service: "posthog_oauth", status: "active" }]);

    const second = await authorize();
    expect(second.serverId).toBe(first.serverId);
    const after = parseConnectedIntegrations(await (await routes.request("/")).json());
    expect(hasCompletedIntegrationConnection(before, "posthog_oauth", after)).toBe(true);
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
