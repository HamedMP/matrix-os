import { createHash, createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const service = "xero_accounting_api";
const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const callback = "/xero/oauth/callback";
const redirectUri = origin + prefix + callback;
const issuer = "https://identity.xero.com";
const api = "https://api.xero.com";
const tenant = "c13aa612-6fd8-4b11-9a9e-c4b6dcf236fa";
const foreignTenant = "aafea612-6fd8-4b11-9a9e-c4b6dcf236fa";
const invoice = "e72b5c45-87b6-4f90-b829-f6f46fc8cabc";
const contact = "a23cf345-87b6-4f90-b829-f6f46fc8cabc";
const scopes = ["openid", "email", "offline_access", "accounting.invoices.read", "accounting.payments.read",
  "accounting.banktransactions.read", "accounting.contacts"];
const connections = [{ id: "f1d72960-2c17-4043-86e4-0f3023def54e", tenantId: tenant,
  tenantType: "ORGANISATION", tenantName: "Xero Demo Company", createdDateUtc: "2026-03-26T03:45:34.000" }];
const clientId = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4";
const clientSecret = "fixture-xero-secret";
const webhookSecret = "fixture-xero-webhook-secret";
const basic = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_xero", handle: "xero-owner", email: "owner@example.test",
    displayName: "Owner", containerId: "xero-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_xero", handle: "xero-other", email: "other@example.test",
    displayName: "Other", containerId: "xero-other" })).id;
  let actor = owner;
  let retired = false;
  let subject = "xero-fixture-owner";
  let challenge = "";
  let access = "fixture-xero-access";
  let refresh = "fixture-xero-refresh";
  let tokenScopes = scopes;
  let allowed: unknown = connections;
  let failRevoke = false;
  let profileUnavailable = false;
  const operations: Array<{ path: string; method: string; tenantId: string | null; body?: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    const headers = new Headers(init?.headers);
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    if (url.origin === issuer && url.pathname === "/connect/token") {
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toBe(basic);
      const form = Object.fromEntries(new URLSearchParams(String(init?.body)));
      if (form.grant_type === "refresh_token") {
        if (form.refresh_token !== refresh) return Response.json({ error: "invalid_grant" }, { status: 400 });
        access = "fixture-xero-rotated-access";
        refresh = "fixture-xero-rotated-refresh";
      } else {
        expect(form).toMatchObject({ grant_type: "authorization_code", code: "fixture-xero-code", redirect_uri: redirectUri });
        expect(createHash("sha256").update(form.code_verifier!).digest("base64url")).toBe(challenge);
      }
      return Response.json({ access_token: access, refresh_token: refresh, expires_in: 1800, token_type: "Bearer", scope: tokenScopes.join(" ") });
    }
    if (url.origin === issuer && url.pathname === "/connect/revocation") {
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toBe(basic);
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({ token: refresh });
      return new Response(null, { status: failRevoke ? 503 : 200 });
    }
    expect(headers.get("authorization")).toBe(`Bearer ${access}`);
    if (url.origin === issuer && url.pathname === "/connect/userinfo") {
      expect(init?.method).toBe("GET");
      if (profileUnavailable) return new Response(null, { status: 503 });
      return Response.json({ sub: subject, email: "Owner@example.test", email_verified: true });
    }
    expect(url.origin).toBe(api);
    const tenantId = headers.get("xero-tenant-id");
    operations.push({ path: url.pathname + url.search, method: init?.method!, tenantId,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (url.pathname === "/connections") return Response.json(allowed);
    expect(tenantId).toBe(tenant);
    const resource = url.pathname.split("/")[3]!;
    return Response.json({ Status: "OK", [resource]: [{ Fixture: true }] });
  });
  vi.stubGlobal("fetch", provider);
  const workspace = await createConfiguredGoogleWorkspace({ db,
    dropbox: { clientId: "fixture-dropbox-client", clientSecret: "fixture-dropbox-secret",
      redirectUri: origin + prefix + "/dropbox/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    xero: { clientId, clientSecret, redirectUri, encryptionKey: Buffer.alloc(32, 43).toString("base64url") },
    isEnabled: async (id, name) => id === owner && name === service,
    isLegacyRetired: async (id, name) => id === owner && name === service && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret, resolveUserId: async () => actor,
    googleWorkspace: workspace.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const connect = async () => {
    const started = await request("/connect", "POST", { service, label: "Demo" });
    expect(started.status).toBe(200);
    const launch = new URL((await started.json()).url);
    expect(isMatrixOAuthAuthorizeUrl(launch.href, service, origin)).toBe(true);
    const authorize = launch.pathname.slice(prefix.length) + launch.search;
    actor = other;
    expect((await app.request(authorize)).status).toBe(403);
    actor = owner;
    const browser = await app.request(authorize);
    expect(browser.status).toBe(302);
    const consent = new URL(browser.headers.get("location")!);
    expect(consent.origin + consent.pathname).toBe("https://login.xero.com/identity/connect/authorize");
    expect(Object.fromEntries(consent.searchParams)).toMatchObject({ client_id: clientId,
      scope: scopes.join(" "), code_challenge_method: "S256", redirect_uri: redirectUri });
    challenge = consent.searchParams.get("code_challenge")!;
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const finish = (headers?: HeadersInit) => app.request(callback + launch.search + "&code=fixture-xero-code", { headers });
    expect((await finish()).status).toBe(403);
    const result = await finish({ cookie });
    expect((await finish({ cookie })).ok).toBe(false);
    return result;
  };
  return { db, owner, other, app, provider, request, operations, connect, setActor: (id: string) => { actor = id; },
    retire: () => { retired = true; }, allow: (next: unknown) => { allowed = next; }, setSubject: (s: string) => { subject = s; },
    setProfileUnavailable: (value: boolean) => { profileUnavailable = value; },
    failRevoke: (value: boolean) => { failRevoke = value; }, useScopes: (next: string[]) => { tokenScopes = next; },
    close: async () => { await workspace.close(); await db.destroy(); } };
}

it("runs the eight existing contracts through the exact owner and live tenant grant", async () => {
  const f = await fixture();
  try {
    expect((await f.connect()).status).toBe(200);
    const [row] = await f.db.listConnectedServices(f.owner);
    expect(row).toMatchObject({ service, user_id: f.owner, account_label: "Demo", account_email: "owner@example.test" });
    expect(row?.pipedream_account_id).toMatch(/^matrix_xero_/);
    const input = { service, connectionId: row!.id, label: "Demo" };
    const boundInput = { ...input, galleryImport: true, accountBinding: { service, connectionId: row!.id,
      accountLabel: "Demo", expectedEmail: "owner@example.test" } };
    const invoke = async (action: string, params = {}, read = true) => {
      const result = await f.request(read ? "/read-call" : "/call", "POST", { ...boundInput, action, params });
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    expect(await invoke("list_organizations")).toEqual(connections);
    for (const [action, resource] of [["list_invoices", "Invoices"], ["list_contacts", "Contacts"],
      ["list_bank_transactions", "BankTransactions"], ["list_payments", "Payments"]]) {
      expect(await invoke(action!, { tenantId: tenant, page: 2, limit: 3 })).toEqual({ Status: "OK", [resource!]: [{ Fixture: true }] });
      expect(f.operations.slice(-2)).toEqual([{ path: "/connections", method: "GET", tenantId: null },
        { path: `/api.xro/2.0/${resource}?page=2&pageSize=3${resource === "Invoices" ? "&summaryOnly=true" : ""}`, method: "GET", tenantId: tenant }]);
    }
    expect(await invoke("get_invoice", { tenantId: tenant, invoiceId: invoice })).toEqual({ Status: "OK", Invoices: [{ Fixture: true }] });
    expect(f.operations.at(-1)).toMatchObject({ path: `/api.xro/2.0/Invoices/${invoice}`, method: "GET", tenantId: tenant });
    const write = { ...input, action: "create_contact", params: { tenantId: tenant, name: "Fixture" } };
    expect((await f.request("/read-call", "POST", write)).status).toBe(403);
    const direct = (action: string, params: Record<string, unknown>) => f.request("/call", "POST", { ...input, action, params });
    expect((await direct("create_contact", write.params)).status).toBe(200);
    expect(f.operations.at(-1)).toEqual({ path: "/api.xro/2.0/Contacts", method: "PUT", tenantId: tenant,
      body: { Contacts: [{ Name: "Fixture" }] } });
    expect((await direct("update_contact", { tenantId: tenant, contactId: contact, firstName: "Name" })).status).toBe(200);
    expect(f.operations.at(-1)).toEqual({ path: `/api.xro/2.0/Contacts/${contact}`, method: "POST", tenantId: tenant,
      body: { Contacts: [{ ContactID: contact, FirstName: "Name" }] } });
    expect((await direct("update_contact", { tenantId: foreignTenant, contactId: contact, name: "Cross tenant" })).status).toBe(403);
    expect(f.operations.at(-1)).toEqual({ path: "/connections", method: "GET", tenantId: null });
    f.allow([]);
    expect((await direct("list_invoices", { tenantId: tenant })).status).toBe(403);
    f.allow([{ tenantId: "invalid" }]);
    expect((await direct("list_organizations", {})).status).toBe(502);
    const requests = f.provider.mock.calls.length;
    f.setActor(f.other);
    expect((await direct("list_organizations", {})).ok).toBe(false);
    expect(f.provider).toHaveBeenCalledTimes(requests);
    f.setActor(f.owner);
    f.setSubject("other-xero-identity");
    expect((await f.request(`/${row!.id}/refresh`, "POST")).status).toBe(409);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, service, row!.id)).toMatchObject({ status: "expired" });
  } finally { await f.close(); }
});

it("fences retirement, refresh, and failed disconnect without falling back to Pipedream", async () => {
  const revokeAccount = vi.fn().mockResolvedValue(undefined);
  const getAppInfo = vi.fn(async () => ({}));
  const createConnectToken = vi.fn();
  const listAccounts = vi.fn(async () => [{ id: "late-sync", app: service, email: "owner@example.test" }]);
  const f = await fixture({ revokeAccount, getAppInfo, createConnectToken, listAccounts } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "legacy-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service, pipedreamAccountId: "legacy-xero",
      accountLabel: "Legacy", scopes: [] });
    f.useScopes(scopes.filter(scope => scope !== "accounting.contacts"));
    expect((await f.connect()).ok).toBe(false);
    expect(await f.db.listConnectedServices(f.owner)).toMatchObject([{ id: legacy.id }]);
    f.useScopes(scopes);
    expect((await f.connect()).status).toBe(200);
    expect(createConnectToken).not.toHaveBeenCalled();
    const direct = (await f.db.listConnectedServices(f.owner)).find(row => row.pipedream_account_id.startsWith("matrix_xero_"))!;
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    f.retire();
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request("/call", "POST", { service, label: "Legacy", connectionId: legacy.id, action: "list_organizations" })).status).toBe(409);
    expect(await (await f.request("/sync", "POST")).json()).toMatchObject({ synced: 0 });
    expect(listAccounts).toHaveBeenCalledOnce();
    const body = JSON.stringify({ external_user_id: "legacy-owner", account_id: "late-webhook", app: service });
    const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
    expect((await f.app.request("/webhook/connected", { method: "POST", headers: { "x-pd-signature": signature }, body })).status).toBe(200);
    const existing = (await f.db.listConnectedServices(f.owner)).map(row => row.pipedream_account_id);
    expect(existing).not.toContain("late-sync");
    expect(existing).not.toContain("late-webhook");
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["legacy-xero"]]);
    f.failRevoke(true);
    expect((await f.request(`/${direct.id}`, "DELETE")).ok).toBe(false);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, service, direct.id)).toMatchObject({ revoking: true });
    expect((await f.request("/read-call", "POST", { service, label: "Demo", connectionId: direct.id, action: "list_organizations" })).ok).toBe(false);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    f.failRevoke(false);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, service, direct.id)).toBeNull();
  } finally { await f.close(); }
});

it("resumes Xero identity verification without sending a consumed refresh token", async () => {
  const f = await fixture();
  try {
    expect((await f.connect()).status).toBe(200);
    const [direct] = await f.db.listConnectedServices(f.owner);
    const refresh = () => f.request(`/${direct!.id}/refresh`, "POST");
    f.setProfileUnavailable(true);
    expect((await refresh()).ok).toBe(false);
    f.setProfileUnavailable(false);
    expect((await refresh()).status).toBe(200);
    expect(f.provider.mock.calls.filter(([, request]) => String(request?.body).includes("grant_type=refresh_token"))).toHaveLength(1);
    expect((await f.request(`/${direct!.id}`, "DELETE")).status).toBe(200);
  } finally { await f.close(); }
});
