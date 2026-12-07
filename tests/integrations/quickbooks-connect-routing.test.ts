import { Hono } from "hono";
import { sql } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { CoreToolService } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import { createCustomMcpRoutes } from "../../packages/gateway/src/integrations/custom-mcp/routes.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { getService } from "../../packages/gateway/src/integrations/registry.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createAccountDeletionAdapters } from "../../packages/platform/src/account-deletion/adapters.js";
import { loadQuickBooksConnectConfig } from "../../packages/platform/src/google-workspace-startup.js";
import { isMatrixOAuthCallback, matrixOAuthSignInReturn } from "../../packages/platform/src/integration-public-path.js";
import { McpAuthError } from "../../packages/platform/src/mcp-auth.js";
import { registerExternalCoreMcpTools, type ExternalCoreToolService } from "../../packages/platform/src/mcp-core-tools.js";
import { createMcpRoutes } from "../../packages/platform/src/mcp-routes.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper.js";
import { createCoreFixture } from "./core-mcp-fixture.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const launchPath = `${prefix}/quickbooks/oauth/authorize`;
const callbackPath = `${prefix}/quickbooks/oauth/callback`;
const callback = `${origin}${callbackPath}`;
const realm = "9341451111111111";
const otherRealm = "9341452222222222";
const accountingScope = "com.intuit.quickbooks.accounting";
const apiOrigins = { sandbox: "https://sandbox-quickbooks.api.intuit.com", production: "https://quickbooks.api.intuit.com" } as const;
const tokenEndpoint = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const revokeEndpoint = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const company = { CompanyInfo: { Id: "23", CompanyName: "Example Test Company" }, time: "2026-12-03T11:00:00Z" };
const invoice = { Invoice: { Id: "55", Balance: 12 } };
const customer = { Customer: { Id: "51", SyncToken: "2", DisplayName: "Example Customer" } };
const basic = `Basic ${Buffer.from("fixture-intuit-client:fixture-intuit-secret").toString("base64")}`;

const queryEntities = [
  ["list_invoices", "Invoice"], ["list_customers", "Customer"], ["list_bills", "Bill"],
  ["list_payments", "Payment"], ["list_purchases", "Purchase"], ["list_accounts", "Account"],
] as const;
const queryResponse = (entity: string) => ({ QueryResponse: { [entity]: [{ Id: "50" }], startPosition: 2, maxResults: 1 } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function fixture(pipedream?: PipedreamConnectClient, environment: keyof typeof apiOrigins = "sandbox") {
  const core = await createCoreFixture([]);
  const other = (await core.db.createUser({ clerkId: "user_other_qb", handle: "qb-other", displayName: "Other",
    email: "other@example.test", containerId: "qb-other" })).id;
  let actor = core.userId;
  let retired = false;
  let failRevoke = false;
  let rotation = 0;
  let clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const writes: unknown[] = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    const headers = new Headers(init?.headers);
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    if (url.href === tokenEndpoint) {
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toBe(basic);
      expect(headers.get("content-type")).toBe("application/x-www-form-urlencoded");
      const params = Object.fromEntries(new URLSearchParams(String(init?.body)));
      if (params.grant_type === "refresh_token") {
        expect(params).toEqual({ grant_type: "refresh_token", refresh_token: `refresh-${rotation}` });
        rotation++;
      } else {
        expect(params).toEqual({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: callback });
      }
      return Response.json({ access_token: `access-${rotation}`, refresh_token: `refresh-${rotation}`, expires_in: 3600,
        x_refresh_token_expires_in: 8_640_000, token_type: "bearer" });
    }
    if (url.href === revokeEndpoint) {
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toBe(basic);
      expect(headers.get("content-type")).toBe("application/json");
      expect(JSON.parse(String(init?.body))).toEqual({ token: `refresh-${rotation}` });
      return new Response(null, { status: failRevoke ? 503 : 200 });
    }
    expect(url.origin).toBe(apiOrigins[environment]);
    expect(headers.get("authorization")).toBe(`Bearer access-${rotation}`);
    expect(url.searchParams.get("minorversion")).toBe("75");
    if (url.pathname === `/v3/company/${otherRealm}/companyinfo/${otherRealm}`) return Response.json({ Fault: {} }, { status: 401 });
    if (url.pathname === `/v3/company/${realm}/companyinfo/${realm}`) return Response.json(company);
    if (url.pathname === `/v3/company/${realm}/invoice/55`) return Response.json(invoice);
    if (url.pathname === `/v3/company/${realm}/query`) {
      expect(init?.method).toBe("GET");
      const query = url.searchParams.get("query");
      const entity = queryEntities.find(([, entity]) => query === `SELECT * FROM ${entity} STARTPOSITION 2 MAXRESULTS 1`)?.[1];
      expect(entity).toBeDefined();
      return Response.json(queryResponse(entity!));
    }
    expect(url.pathname).toBe(`/v3/company/${realm}/customer`);
    expect(init?.method).toBe("POST");
    expect(headers.get("content-type")).toBe("application/json");
    const body = JSON.parse(String(init?.body));
    writes.push(body);
    if (body.SyncToken === "0") return Response.json({ Fault: { Error: [{ code: "5010", Detail: "Provider details stay private" }] } }, { status: 400 });
    return Response.json(customer);
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({ db: core.db,
    quickbooks: { clientId: "fixture-intuit-client", clientSecret: "fixture-intuit-secret", redirectUri: callback,
      environment, encryptionKey: Buffer.alloc(32, 54).toString("base64url") },
    isEnabled: async (id, service) => id === core.userId && service === "quickbooks",
    isLegacyRetired: async (id, service) => id === core.userId && service === "quickbooks" && retired,
    admit: async (_id, work) => work(),
  });
  const app = new Hono().route(prefix, createIntegrationRoutes({ db: core.db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream }));
  const request = (path: string, method: string, body?: unknown) => app.request(origin + prefix + path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const start = async () => {
    const response = await request("/connect", "POST", { service: "quickbooks" });
    expect(response.status).toBe(200);
    const launch = new URL((await response.json()).url);
    expect(isMatrixOAuthAuthorizeUrl(launch.href, "quickbooks", origin)).toBe(true);
    expect(launch.pathname).toBe(launchPath);
    actor = other;
    try { expect((await app.request(launch)).status).toBe(403); }
    finally { actor = core.userId; }
    const browser = await app.request(launch);
    expect(browser.status).toBe(302);
    const consent = new URL(browser.headers.get("location")!);
    expect(consent.origin + consent.pathname).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(Object.fromEntries(consent.searchParams)).toEqual({ client_id: "fixture-intuit-client", response_type: "code",
      scope: accountingScope, redirect_uri: callback, state: launch.searchParams.get("state") });
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const finish = (realmParameters: string, headers?: HeadersInit) =>
      app.request(callback + launch.search + `&code=fixture-code${realmParameters}`, { headers });
    return { finish, cookie };
  };
  const connect = async () => {
    const { finish, cookie } = await start();
    expect((await finish(`&realmId=${realm}`, { cookie })).status).toBe(200);
    expect((await finish(`&realmId=${realm}`, { cookie })).ok).toBe(false);
    const rows = await core.db.listConnectedServices(core.userId);
    const connected = rows.find(row => row.pipedream_account_id.startsWith("matrix_quickbooks_"));
    expect(connected).toMatchObject({ service: "quickbooks", account_label: "Example Test Company",
      account_email: null, scopes: [accountingScope], user_id: core.userId });
    return connected!;
  };
  return { ...core, request, start, connect, writes, provider, runtime: configured.runtime,
    setActor: (id: string) => { actor = id; }, other, retire: () => { retired = true; },
    expire: () => { clock += 3601_000; }, setRevokeFailure: (value: boolean) => { failRevoke = value; },
    close: async () => { await configured.close(); await core.close(); } };
}

it("exposes the exact QuickBooks Matrix browser paths", () => {
  const target = `${origin}${launchPath}?state=${"a".repeat(43)}`;
  expect(isMatrixOAuthAuthorizeUrl(target, "quickbooks", origin)).toBe(true);
  expect(isMatrixOAuthAuthorizeUrl(target + `&realmId=${realm}`, "quickbooks", origin)).toBe(false);
  expect(matrixOAuthSignInReturn("GET", target)).toBe(launchPath + new URL(target).search);
  expect(isMatrixOAuthCallback("GET", callbackPath)).toBe(true);
  expect(isMatrixOAuthCallback("POST", callbackPath)).toBe(false);
  expect(isMatrixOAuthCallback("GET", callbackPath + "/untested")).toBe(false);
});

it("exchanges a QuickBooks grant only with browser proof and a single verified realm", async () => {
  const f = await fixture();
  try {
    const { finish, cookie } = await f.start();
    expect((await finish(`&realmId=${realm}`)).status).toBe(403);
    expect((await finish("", { cookie })).status).toBe(400);
    expect((await finish(`&realmId=${realm}&realmId=${otherRealm}`, { cookie })).status).toBe(400);
    expect((await finish("&realmId=../../other-company", { cookie })).status).toBe(400);
    expect(f.provider).not.toHaveBeenCalled();
    expect((await finish(`&realmId=${otherRealm}`, { cookie })).ok).toBe(false);
    expect((await finish(`&realmId=${realm}`, { cookie })).ok).toBe(false);
    expect(await f.db.listConnectedServices(f.userId)).toEqual([]);
    expect((await f.connect()).service).toBe("quickbooks");
  } finally { await f.close(); }
});

it.each(["sandbox", "production"] as const)("keeps QuickBooks actions on the %s host and guards the company before refreshing", async environment => {
  const f = await fixture(undefined, environment);
  try {
    const connection = await f.connect();
    const selected = { service: "quickbooks", connectionId: connection.id, label: connection.account_label };
    const call = (action: string, params: Record<string, unknown>, route = "/call") =>
      f.request(route, "POST", { ...selected, action, params });
    const check = async (response: Response, expected: unknown) => {
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual(expected);
    };
    expect(Object.keys(getService("quickbooks")!.actions).sort()).toEqual([
      "get_company", "get_invoice", "create_customer", "update_customer", ...queryEntities.map(([action]) => action),
    ].sort());
    await check(await call("get_company", { companyId: realm }, "/read-call"), company);
    for (const [action, entity] of queryEntities) {
      await check(await call(action, { companyId: realm, startPosition: 2, limit: 1 }), queryResponse(entity));
    }
    await check(await call("get_invoice", { companyId: realm, invoiceId: "55" }), invoice);
    expect((await call("create_customer", { companyId: realm, displayName: "Example Customer" }, "/read-call")).status).toBe(403);
    f.expire();
    f.provider.mockClear();
    expect((await call("get_company", { companyId: otherRealm }, "/read-call")).status).toBe(403);
    expect((await call("create_customer", { companyId: otherRealm, displayName: "Wrong company" })).status).toBe(403);
    f.setActor(f.other);
    expect((await call("get_company", { companyId: realm })).ok).toBe(false);
    f.setActor(f.userId);
    expect(f.provider).not.toHaveBeenCalled();
    await check(await call("create_customer", { companyId: realm, displayName: "Example Customer", email: "example@example.test" }), customer);
    await check(await call("update_customer", { companyId: realm, customerId: "51", syncToken: "1", phone: "555-0100" }), customer);
    const stale = await call("update_customer", { companyId: realm, customerId: "51", syncToken: "0", givenName: "Stale" });
    expect(stale.ok).toBe(false);
    expect(await stale.text()).not.toContain("Provider details");
    expect(f.writes).toEqual([
      { DisplayName: "Example Customer", PrimaryEmailAddr: { Address: "example@example.test" } },
      { Id: "51", SyncToken: "1", sparse: true, PrimaryPhone: { FreeFormNumber: "555-0100" } },
      { Id: "51", SyncToken: "0", sparse: true, GivenName: "Stale" },
    ]);
    expect(f.provider.mock.calls.filter(([url]) => url === tokenEndpoint)).toHaveLength(1);
  } finally { await f.close(); }
});

it("selects one configured Intuit environment and requires its exact Matrix callback", () => {
  const env = { MATRIX_APP_ORIGIN: origin, QUICKBOOKS_CONNECT_OAUTH_CLIENT_ID: "fixture-intuit-client",
    QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET: "fixture-intuit-secret",
    QUICKBOOKS_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 54).toString("base64url"),
    QUICKBOOKS_CONNECT_OAUTH_CALLBACK_URL: callback, QUICKBOOKS_CONNECT_ENVIRONMENT: "sandbox" };
  expect(loadQuickBooksConnectConfig({})).toBeUndefined();
  expect(loadQuickBooksConnectConfig(env)).toMatchObject({ environment: "sandbox", redirectUri: callback });
  expect(loadQuickBooksConnectConfig({ ...env, QUICKBOOKS_CONNECT_ENVIRONMENT: "production" })).toMatchObject({ environment: "production" });
  expect(() => loadQuickBooksConnectConfig({ ...env, QUICKBOOKS_CONNECT_ENVIRONMENT: "test" })).toThrow();
  expect(() => loadQuickBooksConnectConfig({ ...env, QUICKBOOKS_CONNECT_OAUTH_CALLBACK_URL: `${callback}?` })).toThrow();
  expect(() => loadQuickBooksConnectConfig({ ...env, QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET: undefined })).toThrow();
});

it("retains retryable owner cleanup and stops retired QuickBooks legacy actions and imports", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn();
  const listAccounts = vi.fn(async () => [{ id: "old-pd-discovered", app: "quickbooks", email: "owner@example.test" }]);
  const f = await fixture({ revokeAccount, createConnectToken, listAccounts, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.userId, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.userId, service: "quickbooks", pipedreamAccountId: "old-pd-quickbooks",
      accountLabel: "Legacy QuickBooks", scopes: [] });
    const direct = await f.connect();
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    const input = { service: "quickbooks", action: "get_company", params: { companyId: realm }, label: "Legacy QuickBooks", connectionId: legacy.id };
    expect((await f.request("/call", "POST", input)).status).toBe(409);
    expect((await f.request("/read-call", "POST", input)).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    const sync = await f.request("/sync", "POST");
    expect(sync.status).toBe(200);
    expect((await sync.json()).synced).toBe(0);
    expect(await f.db.listConnectedServices(f.userId)).toHaveLength(2);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["old-pd-quickbooks"], ["old-pd-quickbooks"]]);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    f.setRevokeFailure(true);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(502);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.userId, "quickbooks", direct.id)).toMatchObject({ revoking: true });
    expect((await f.request("/read-call", "POST", { ...input, connectionId: direct.id, label: direct.account_label })).ok).toBe(false);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    f.setRevokeFailure(false);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.listConnectedServices(f.userId)).toEqual([]);
    expect(f.provider.mock.calls.filter(([url]) => url === revokeEndpoint)).toHaveLength(2);
  } finally { await f.close(); }
});

it("runs only the selected company's exact approved Core customer update once", async () => {
  const f = await fixture();
  try {
    const connection = await f.connect();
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
    const service = listed.services.find((app: { serverId: string }) => app.serverId === connection.id).service;
    const write = { service, tool: "update_customer", arguments: { companyId: realm, customerId: "51", syncToken: "1", givenName: "Example" } };
    const pending = JSON.parse((await tool("call_tool", write)).content[0]!.text);
    expect(pending.status).toBe("pending_approval");
    const approvalId = pending.approvalId;
    expect((await tool("call_tool", { ...write, approval_id: approvalId })).isError).toBe(true);
    const response = await owner.request(`/api/mcp-servers/core/external-approvals/${approvalId}`, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "approve" }) });
    expect(await response.json()).toEqual({ status: "approved" });
    expect((await tool("call_tool", { ...write, approval_id: approvalId,
      arguments: { ...write.arguments, companyId: otherRealm } })).isError).toBe(true);
    expect(f.writes).toEqual([]);
    expect((await tool("call_tool", { ...write, approval_id: approvalId })).isError).not.toBe(true);
    expect((await tool("call_tool", { ...write, approval_id: approvalId })).isError).toBe(true);
    expect(f.writes).toEqual([{ Id: "51", SyncToken: "1", sparse: true, GivenName: "Example" }]);
  } finally { await f.close(); }
});

it("routes owner deletion through the native QuickBooks grant revoker", async () => {
  const { db } = await createTestPlatformDb();
  const userId = "11111111-1111-4111-8111-111111111111";
  const connectionId = "22222222-2222-4222-8222-222222222222";
  try {
    await sql`INSERT INTO users (id,clerk_id,handle,display_name,email,container_id)
      VALUES (${userId},'user_quickbooks','books','Owner','owner@example.test','books')`.execute(db.executor);
    await sql`CREATE TABLE connected_services (id UUID PRIMARY KEY,user_id UUID,service TEXT,pipedream_account_id TEXT,status TEXT)`.execute(db.executor);
    await sql`INSERT INTO connected_services VALUES (${connectionId},${userId},'quickbooks',${"matrix_quickbooks_" + connectionId},'expired')`.execute(db.executor);
    const revoke = vi.fn(async () => true);
    await createAccountDeletionAdapters({ db, clerkSecretKey: "fixture", r2PrefixRoot: "sync", googleWorkspace: { revoke } })
      .integrations({ clerkUserId: "user_quickbooks", appleTokens: [] });
    expect(revoke).toHaveBeenCalledExactlyOnceWith(userId, "quickbooks", connectionId);
  } finally { await destroyTestPlatformDb(db); }
});
