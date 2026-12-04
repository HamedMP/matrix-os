import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { Hono } from "hono";
import { sql } from "kysely";
import { expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { isMatrixOAuthCallback, matrixOAuthSignInReturn } from "../../packages/platform/src/integration-public-path.js";

import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { CoreToolService } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import { createCustomMcpRoutes } from "../../packages/gateway/src/integrations/custom-mcp/routes.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createAccountDeletionAdapters } from "../../packages/platform/src/account-deletion/adapters.js";
import { loadZendeskConnectConfig } from "../../packages/platform/src/google-workspace-startup.js";
import { McpAuthError } from "../../packages/platform/src/mcp-auth.js";
import { registerExternalCoreMcpTools, type ExternalCoreToolService } from "../../packages/platform/src/mcp-core-tools.js";
import { createMcpRoutes } from "../../packages/platform/src/mcp-routes.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper.js";
import { createCoreFixture } from "./core-mcp-fixture.js";

const origin = "https://matrix.example.test";
const launcher = "/api/integrations/zendesk/oauth/authorize";
const callback = "/api/integrations/zendesk/oauth/callback";
const valid = launcher + "?state=" + "a".repeat(43);

it("admits only the exact Zendesk browser launcher and public callback paths", () => {
  expect(isMatrixOAuthAuthorizeUrl(origin + valid, "zendesk", origin)).toBe(true);
  expect(isMatrixOAuthAuthorizeUrl(origin + valid + "&tenant=acme", "zendesk", origin)).toBe(false);
  expect(matrixOAuthSignInReturn("GET", origin + valid)).toBe(valid);
  expect(matrixOAuthSignInReturn("POST", origin + valid)).toBeNull();
  expect(isMatrixOAuthCallback("GET", callback)).toBe(true);
  expect(isMatrixOAuthCallback("GET", callback + "/")).toBe(false);
  expect(isMatrixOAuthCallback("POST", callback)).toBe(false);
});

const network = vi.hoisted(() => ({ request: vi.fn(), lookup: vi.fn() }));
vi.mock("node:https", async importOriginal => ({
  ...await importOriginal<typeof import("node:https")>(),
  request: (...args: unknown[]) => network.request(...args),
}));
vi.mock("node:dns/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:dns/promises")>(),
  lookup: (...args: unknown[]) => network.lookup(...args),
}));

const scopes = "tickets:read tickets:write users:read";
const ticket = { id: 42, requester_id: 220, subject: "Support request", status: "open" };
const comments = { comments: [{ id: 10, author_id: 220, body: "Requester comment", public: true }],
  meta: { has_more: true, after_cursor: "fixture/next+=" } };
const accountEmail = "z-owner@example.test";
const tickets = { tickets: [ticket], meta: { has_more: false, after_cursor: null } };
const prefix = "/api/integrations";
const accountIds = ["first-support", "second-support"];
const key = Buffer.alloc(32, 113).toString("base64url");
const env = { MATRIX_APP_ORIGIN: origin, ZENDESK_CONNECT_OAUTH_CLIENT_ID: "matrix-zendesk",
  ZENDESK_CONNECT_OAUTH_CLIENT_SECRET: "fixture-secret", ZENDESK_CONNECT_OAUTH_CALLBACK_URL: origin + callback,
  ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY: key };

it("requires a complete dedicated Zendesk configuration with the exact Matrix callback", () => {
  expect(loadZendeskConnectConfig({})).toBeUndefined();
  expect(() => loadZendeskConnectConfig({ ...env, ZENDESK_CONNECT_OAUTH_CALLBACK_URL: origin + "/wrong" })).toThrow();
  expect(() => loadZendeskConnectConfig({ ...env, MCP_CREDENTIAL_ENCRYPTION_KEY: key })).toThrow();
  expect(loadZendeskConnectConfig(env)).toEqual({ clientId: "matrix-zendesk", clientSecret: "fixture-secret",
    redirectUri: origin + callback, encryptionKey: key });
});

function providerEdge() {
  let failingRevoke: string | null = null;
  let privateDns = false;
  const tokens = new Map<string, { rotation: number; accessRevoked: boolean; refreshRevoked: boolean }>();
  const calls: Array<{ host: string; path: string; method: string; body: Record<string, unknown> | undefined }> = [];
  const challenges = new Map<string, string>();
  network.lookup.mockReset().mockImplementation(async (hostname: string) => {
    expect(accountIds.map(id => id + ".zendesk.com")).toContain(hostname);
    return [{ address: "203.0.114.1", family: 4 }, ...(privateDns ? [{ address: "127.0.0.1", family: 4 }] : [])];
  });
  network.request.mockReset().mockImplementation((url: URL, init: RequestOptions, receive: (r: IncomingMessage) => void) => {
    const host = url.hostname;
    const id = host.split(".", 1)[0]!;
    expect(accountIds).toContain(id);
    expect(init).toMatchObject({ servername: host, agent: false, signal: expect.any(AbortSignal), lookup: expect.any(Function) });
    init.lookup!(host, { all: true }, (error, addresses) => {
      expect(error).toBeNull();
      expect(addresses).toEqual([{ address: "203.0.114.1", family: 4 }]);
    });
    return Object.assign(new EventEmitter(), { end(body?: string) {
      const parsed = body ? JSON.parse(body) as Record<string, unknown> : undefined;
      calls.push({ host, path: url.pathname + url.search, method: init.method!, body: parsed });
      function reply(status: number, data?: unknown) {
        receive(Object.assign(Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))]),
          { statusCode: status, headers: {} }) as unknown as IncomingMessage);
      }
      function tokenPair(rotation: number) {
        tokens.set(id, { rotation, accessRevoked: false, refreshRevoked: false });
        reply(200, { access_token: `access-${id}-${rotation}`, refresh_token: `refresh-${id}-${rotation}`,
          expires_in: 1800, token_type: "bearer", scope: scopes });
      }
      const current = tokens.get(id);
      if (url.pathname === "/oauth/tokens") {
        expect(parsed).toMatchObject({ client_id: "matrix-zendesk", client_secret: "fixture-secret", expires_in: 1800 });
        if (parsed?.grant_type === "authorization_code") {
          expect(parsed).toMatchObject({ code: `code-${id}`, redirect_uri: origin + callback });
          expect(createHash("sha256").update(String(parsed.code_verifier)).digest("base64url")).toBe(challenges.get(id));
          return tokenPair(0);
        }
        expect(parsed?.grant_type).toBe("refresh_token");
        if (parsed?.refresh_token !== `refresh-${id}-${current?.rotation}`) return reply(400, { error: "invalid_grant" });
        return current?.refreshRevoked ? reply(400, { error: "invalid_grant" }) : tokenPair(current!.rotation + 1);
      }
      const authorization = new Headers(init.headers as HeadersInit).get("authorization");
      if (authorization !== `Bearer access-${id}-${current?.rotation}`) return reply(401, { error: "invalid_token" });
      if (init.method === "DELETE") {
        expect(url.pathname).toBe("/api/v2/oauth/tokens/current.json");
        if (current!.accessRevoked) return reply(401);
        if (failingRevoke === id) { failingRevoke = null; return reply(503); }
        current!.accessRevoked = true;
        // A retired first access token still has a refresh token. The next
        // access token can be revoked together with its refresh token.
        current!.refreshRevoked = current!.rotation >= 2;
        return reply(204);
      }
      if (current!.accessRevoked) return reply(401, { error: "invalid_token" });
      if (url.pathname === "/api/v2/users/me.json") return reply(200, { user: { id: 42, active: true, suspended: false,
        email: accountEmail, verified: true, name: "Zendesk owner" } });
      if (url.pathname === "/api/v2/tickets.json") return reply(200, tickets);
      if (url.pathname === "/api/v2/tickets/42/comments.json") return reply(200, comments);
      expect(url.pathname).toBe("/api/v2/tickets/42.json");
      return reply(200, { ticket: init.method === "PUT" ? { ...ticket, status: "solved" } : ticket });
    } });
  });
  return { calls, challenges, addPrivateDns: () => { privateDns = true; }, clearPrivateDns: () => { privateDns = false; },
    rejectCurrentAccess: (id: string) => { tokens.get(id)!.accessRevoked = true; },
    failRotatedRevoke: (id: string) => {
      const current = tokens.get(id)!;
      current.accessRevoked = true;
      failingRevoke = id;
    }, tokens };
}

async function fixture(pipedream?: PipedreamConnectClient) {
  const edge = providerEdge();
  const core = await createCoreFixture([]);
  const other = (await core.db.createUser({ clerkId: "user_z_other", handle: "z-other", displayName: "Other",
    email: "other@example.test", containerId: "z-other" })).id;
  let actor = core.userId;
  let enabled = true;
  let retired = false;
  const configured = await createConfiguredGoogleWorkspace({
    db: core.db, zendesk: loadZendeskConnectConfig(env),
    isEnabled: async (owner, service) => owner === core.userId && service === "zendesk" && enabled,
    isLegacyRetired: async (owner, service) => owner === core.userId && service === "zendesk" && retired,
    admit: async (_id, work) => work(),
  });
  const app = new Hono().route(prefix, createIntegrationRoutes({ db: core.db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream }));
  const post = (path: string, method: string, payload?: unknown) => app.request(origin + prefix + path,
    { method, ...(payload ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {}) });
  const connect = async (tenant: string, label: string) => {
    const res = await post("/connect", "POST", { service: "zendesk", label });
    expect(res.status).toBe(200);
    const launched = new URL((await res.json()).url);
    expect(launched.pathname).toBe(launcher);
    actor = other;
    expect((await app.request(launched)).status).toBe(403);
    actor = core.userId;
    const prompted = await app.request(launched);
    expect(prompted.status).toBe(200);
    const proof = /name="proof" value="([a-f0-9]{64})"/.exec(await prompted.text())?.[1];
    expect(proof).toBeDefined();
    const state = launched.searchParams.get("state")!;
    const submit = (value: string, formProof = proof!) => app.request(origin + launcher, { method: "POST",
      body: new URLSearchParams({ state, proof: formProof, tenant: value }) });
    expect((await submit("https://fake.zendesk.com@elsewhere.test/")).status).toBe(400);
    expect((await submit(tenant, "a".repeat(64))).status).toBe(403);
    expect((await submit("a".repeat(1200))).status).toBe(413);
    actor = other;
    expect((await submit(tenant)).status).toBe(403);
    actor = core.userId;
    const redirects = await Promise.all([submit(tenant), submit(tenant)]);
    expect(redirects.map(response => response.status).sort()).toEqual([303, 403]);
    const redirect = redirects.find(response => response.status === 303)!;
    const consent = new URL(redirect.headers.get("location")!);
    expect(consent.origin + consent.pathname).toBe(`https://${tenant}.zendesk.com/oauth/authorizations/new`);
    expect(Object.fromEntries(consent.searchParams)).toMatchObject({ scope: scopes, code_challenge_method: "S256",
      redirect_uri: origin + callback, state });
    edge.challenges.set(tenant, consent.searchParams.get("code_challenge")!);
    expect((await submit(tenant === accountIds[0] ? accountIds[1]! : accountIds[0]!)).status).toBe(403);
    const browserCookie = redirect.headers.get("set-cookie")!.split(";", 1)[0]!;
    const finish = (headers?: HeadersInit, extra = "") => app.request(origin + callback + launched.search + "&code=code-" + tenant + extra,
      { headers });
    expect((await finish()).status).toBe(403);
    expect((await finish({ cookie: browserCookie }, "&tenant=another")).status).toBe(400);
    expect((await finish({ cookie: browserCookie })).status).toBe(200);
    expect((await finish({ cookie: browserCookie })).ok).toBe(false);
    const account = (await core.db.listConnectedServices(core.userId)).find(row => row.account_label === label)!;
    expect(account).toMatchObject({ account_email: accountEmail, pipedream_account_id: expect.stringMatching(/^matrix_zendesk_/) });
    return account.id;
  };
  return { ...edge, ...core, runtime: configured.runtime, connect, post, other,
    impersonate: () => { actor = other; }, restore: () => { actor = core.userId; },
    retire: () => { retired = true; }, disable: () => { enabled = false; },
    close: async () => { await configured.close(); await core.close(); } };
}

it("preserves Zendesk ticket and comment contracts, app scopes, and exact tenant and owner binding", async () => {
  const f = await fixture();
  try {
    const first = await f.connect(accountIds[0]!, "First");
    const second = await f.connect(accountIds[1]!, "Second");
    expect(first).not.toBe(second);
    const firstTarget = { service: "zendesk", connectionId: first, label: "First" };
    const installedApp = { service: "zendesk", label: "Second", galleryImport: true,
      accountBinding: { service: "zendesk", connectionId: second, accountLabel: "Second", expectedEmail: accountEmail } };
    const data = async (response: Response) => {
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    expect(await data(await f.post("/read-call", "POST", { ...firstTarget, action: "list_tickets", params: { limit: 3 } }))).toEqual(tickets);
    expect(await data(await f.post("/read-call", "POST", { ...firstTarget, action: "get_ticket", params: { ticketId: "42" } }))).toEqual({ ticket });
    expect(await data(await f.post("/read-call", "POST", { ...installedApp, action: "list_comments",
      params: { ticketId: "42", cursor: "fixture/next+=" } }))).toEqual(comments);
    const beforeRefusals = f.calls.length;
    expect((await f.post("/read-call", "POST", { ...firstTarget, action: "update_ticket", params: { ticketId: "42", status: "solved" } })).status).toBe(403);
    expect((await f.post("/read-call", "POST", { ...firstTarget, action: "list_tickets", params: { subdomain: accountIds[1] } })).ok).toBe(false);
    f.impersonate();
    expect((await f.post("/read-call", "POST", { ...firstTarget, action: "list_tickets" })).ok).toBe(false);
    f.restore();
    f.addPrivateDns();
    expect((await f.post("/read-call", "POST", { ...firstTarget, action: "list_tickets" })).ok).toBe(false);
    f.clearPrivateDns();
    expect(f.calls).toHaveLength(beforeRefusals);
    const reads = f.calls.filter(call => call.path.includes("/tickets"));
    expect(reads.map(({ host, path, method }) => [host, path, method])).toEqual([
      ["first-support.zendesk.com", "/api/v2/tickets.json?page%5Bsize%5D=3", "GET"],
      ["first-support.zendesk.com", "/api/v2/tickets/42.json", "GET"],
      ["second-support.zendesk.com", "/api/v2/tickets/42/comments.json?page%5Bsize%5D=25&page%5Bafter%5D=fixture%2Fnext%2B%3D", "GET"],
    ]);
    expect((await f.post(`/${second}/refresh`, "POST")).status).toBe(200);
    expect(f.tokens.get(accountIds[1]!)?.rotation).toBe(1);
    f.rejectCurrentAccess(accountIds[1]!);
    expect(await data(await f.post("/read-call", "POST", { ...installedApp, action: "list_tickets" }))).toEqual(tickets);
    expect(f.tokens.get(accountIds[1]!)?.rotation).toBe(2);
  } finally { await f.close(); }
});

it("retains both legacy and rotated direct grants for a retry when remote Zendesk cleanup fails", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn();
  const f = await fixture({ revokeAccount, createConnectToken, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.userId, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.userId, service: "zendesk", pipedreamAccountId: "fixture-legacy",
      accountLabel: "Legacy", scopes: [] });
    const direct = await f.connect(accountIds[0]!, "Direct");
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    expect((await f.post("/call", "POST", { service: "zendesk", action: "list_tickets", connectionId: legacy.id })).status).toBe(409);
    expect((await f.post(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.post(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.post(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy"], ["fixture-legacy"]]);
    expect((await f.post(`/${direct}/refresh`, "POST")).status).toBe(200);
    // Remote access removal already completed and the refresh token still
    // works. Make the subsequent revoke of the rotated token fail once.
    f.failRotatedRevoke(accountIds[0]!);
    f.disable();
    expect((await f.post(`/${direct}`, "DELETE")).status).toBe(502);
    expect(f.tokens.get(accountIds[0]!)?.rotation).toBe(2);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.userId, "zendesk", direct)).toMatchObject({ revoking: true });
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct]);
    expect((await f.post(`/${direct}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.userId, "zendesk", direct)).toBeNull();
    expect(f.tokens.get(accountIds[0]!)).toMatchObject({ rotation: 2, accessRevoked: true, refreshRevoked: true });
  } finally { await f.close(); }
});

it("updates the exact approved Zendesk ticket once through the real external Core approval path", async () => {
  const f = await fixture();
  try {
    const connectionId = await f.connect(accountIds[1]!, "Support");
    const core = new CoreToolService({ broker: f.broker, approvals: f.db,
      apps: createCoreConnectedApps({ db: f.db, googleWorkspace: f.runtime }), usage: { record: () => {} } });
    const resourceUrl = origin + "/mcp";
    const mcp = new Hono().route("/", createMcpRoutes({ resourceUrl, issuer: origin,
      verify: async token => {
        if (token !== "external-client") throw new McpAuthError("invalid_token");
        return { userId: f.actorId, clientId: "fixture-client", expiresAt: Math.floor(Date.now() / 1000) + 3600 };
      },
      context: () => ({ listComputers: async () => ({ items: [], selectedSlot: null, hasMore: false, limit: 20 }),
        resolveRuntime: async () => { throw new Error("no computers in this fixture"); } }) as never,
      extendServer: async (server, principal, signal) => registerExternalCoreMcpTools(server, {
        core: core as unknown as ExternalCoreToolService, principal, signal, userId: f.userId }) }));
    const owner = new Hono().route("/api/mcp-servers", createCustomMcpRoutes({ broker: f.broker,
      resolveUserId: async () => f.userId, ownerApprovals: f.db, coreServiceSlugs: userId => core.serviceSlugs(userId) }));
    const tool = async (name: string, args: Record<string, unknown>) => {
      const response = await mcp.request(resourceUrl, { method: "POST", headers: { authorization: "Bearer external-client",
        "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      expect(response.status).toBe(200);
      return (await response.json()).result as { isError?: boolean; content: Array<{ text: string }> };
    };
    const listed = JSON.parse((await tool("list_services", {})).content[0]!.text);
    const service = listed.services.find((app: { serverId: string }) => app.serverId === connectionId).service;
    const write = { service, tool: "update_ticket", arguments: { ticketId: "42", status: "solved", priority: "high" } };
    const pending = JSON.parse((await tool("call_tool", write)).content[0]!.text);
    expect(pending.status).toBe("pending_approval");
    const approvalId = pending.approvalId;
    expect((await tool("call_tool", { ...write, approval_id: approvalId })).isError).toBe(true);
    const response = await owner.request(`/api/mcp-servers/core/external-approvals/${approvalId}`, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "approve" }) });
    expect(await response.json()).toEqual({ status: "approved" });
    expect((await tool("call_tool", { ...write, approval_id: approvalId, arguments: { ...write.arguments, ticketId: "101" } })).isError).toBe(true);
    expect(f.calls.filter(call => call.method === "PUT")).toEqual([]);
    expect((await tool("call_tool", { ...write, approval_id: approvalId })).isError).not.toBe(true);
    expect((await tool("call_tool", { ...write, approval_id: approvalId })).isError).toBe(true);
    expect(f.calls.filter(call => call.method === "PUT")).toEqual([{ host: "second-support.zendesk.com",
      path: "/api/v2/tickets/42.json", method: "PUT", body: { ticket: { status: "solved", priority: "high" } } }]);
  } finally { await f.close(); }
});

it("keeps a rotated Zendesk grant after a transient local save failure", async () => {
  const f = await fixture();
  try {
    const direct = await f.connect(accountIds[0]!, "Work");
    expect((await f.post(`/${direct}/refresh`, "POST")).status).toBe(200);
    f.failRotatedRevoke(accountIds[0]!);
    const saveRotation = vi.spyOn(f.db.googleWorkspaceStore!, "saveRotatedRevocation")
      .mockRejectedValueOnce(new Error("temporary fixture storage failure"));
    expect((await f.post(`/${direct}`, "DELETE")).status).toBe(502);
    expect(saveRotation).toHaveBeenCalledTimes(2);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct]);
    expect((await f.post(`/${direct}`, "DELETE")).status).toBe(200);
    expect(f.tokens.get(accountIds[0]!)).toMatchObject({ rotation: 2, accessRevoked: true, refreshRevoked: true });
  } finally { await f.close(); }
});

it("keeps cleanup pending when a stale Zendesk token can't prove revocation", async () => {
  const f = await fixture();
  try {
    const direct = await f.connect(accountIds[0]!, "Work");
    expect((await f.post(`/${direct}/refresh`, "POST")).status).toBe(200);
    f.failRotatedRevoke(accountIds[0]!);
    vi.spyOn(f.db.googleWorkspaceStore!, "saveRotatedRevocation")
      .mockRejectedValue(new Error("fixture storage failure"));
    expect((await f.post(`/${direct}`, "DELETE")).status).toBe(502);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct]);
    expect((await f.post(`/${direct}`, "DELETE")).status).toBe(502);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.userId, "zendesk", direct)).toMatchObject({
      revoking: true, revocationRotationPending: true,
    });
  } finally { await f.close(); }
});

it("routes owner account deletion through the native grant revoker", async () => {
  const { db } = await createTestPlatformDb();
  const userId = "11111111-1111-4111-8111-111111111111";
  const connectionId = "22222222-2222-4222-8222-222222222222";
  try {
    await sql`INSERT INTO users (id,clerk_id,handle,display_name,email,container_id)
      VALUES (${userId},'user_zendesk','zendesk','Owner','owner@example.test','zendesk')`.execute(db.executor);
    await sql`CREATE TABLE connected_services (id UUID PRIMARY KEY,user_id UUID,service TEXT,pipedream_account_id TEXT,status TEXT)`.execute(db.executor);
    await sql`INSERT INTO connected_services VALUES (${connectionId},${userId},'zendesk',${"matrix_zendesk_" + connectionId},'expired')`.execute(db.executor);
    const revoke = vi.fn(async () => true);
    await createAccountDeletionAdapters({ db, clerkSecretKey: "fixture", r2PrefixRoot: "sync",
      googleWorkspace: { revoke } })
      .integrations({ clerkUserId: "user_zendesk", appleTokens: [] });
    expect(revoke).toHaveBeenCalledExactlyOnceWith(userId, "zendesk", connectionId);
  } finally { await destroyTestPlatformDb(db); }
});
