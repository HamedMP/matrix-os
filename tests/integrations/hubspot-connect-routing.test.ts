import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const oauth = "/hubspot/oauth";
const callback = origin + prefix + oauth + "/callback";
const crmOrigin = "https://api.hubapi.com";
const crm = "/crm/objects/2026-09";
const clientId = "51365516-be92-4419-869a-2c391d7abf2e";
const clientSecret = "fixture-hubspot-secret";
const webhookSecret = "fixture-integration-webhook-secret";
const scopes = ["crm.objects.contacts.read", "crm.objects.contacts.write", "crm.objects.companies.read",
  "crm.objects.companies.write", "crm.objects.deals.read", "crm.objects.deals.write"];
const emailScope = "crm.objects.emails.read";
const accountEmail = "owner@example.test";
const portal = 321;
const hubspotUser = 456;
const record = { id: "9", properties: { firstname: "Contact" }, createdAt: "2026-10-12T08:00:00Z", archived: false };
const page = { results: [record], paging: { next: { after: "Zml4dHVyZQ%3D%3D", link: "?after=Zml4dHVyZQ%3D%3D" } } };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_hubspot", handle: "hubspot-owner", displayName: "Owner",
    email: accountEmail, containerId: "hubspot-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_hubspot", handle: "hubspot-other", displayName: "Other",
    email: "other@example.test", containerId: "hubspot-other" })).id;
  let actor = owner;
  let retired = false;
  let account = portal;
  let userLevel = true;
  let grantedScopes = [...scopes, emailScope];
  let access = "fixture-access";
  let refresh = "fixture-refresh";
  let revoked = false;
  let failRevoke = false;
  const operations: Array<{ method: string; path: string; query: Record<string, string>; body?: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    if (url.pathname === "/oauth/2026-09/token") {
      expect(url.origin).toBe(crmOrigin);
      const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
      expect(body).toMatchObject({ client_id: clientId, client_secret: clientSecret });
      if (body.grant_type === "refresh_token") {
        expect(body.refresh_token).toBe(refresh);
        if (revoked) return Response.json({ error: "invalid_grant" }, { status: 400 });
        access = "refreshed-access";
        refresh = "refreshed-refresh";
      } else {
        expect(body).toMatchObject({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: callback });
      }
      return Response.json({ access_token: access, refresh_token: refresh, hub_id: account, token_type: "bearer", expires_in: 1800, scopes: grantedScopes });
    }
    if (url.pathname === "/oauth/2026-09/token/introspect") {
      expect(url.origin).toBe(crmOrigin);
      const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
      if (body.token_type_hint === "refresh_token") {
        expect(body).toEqual({ token: refresh, token_type_hint: "refresh_token", client_id: clientId, client_secret: clientSecret });
        return Response.json({ active: !revoked });
      }
      expect(body).toEqual({ token: access, token_type_hint: "access_token", client_id: clientId, client_secret: clientSecret });
      return Response.json({ active: true, client_id: clientId, hub_id: account, user_id: hubspotUser, user: accountEmail,
        token_use: "access_token", token_type: "Bearer", scopes: grantedScopes,
        signed_access_token: { hubId: account, userId: hubspotUser, isUserLevel: userLevel } });
    }
    if (url.pathname === "/oauth/2026-09/token/revoke") {
      expect(url.origin).toBe(crmOrigin);
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toMatchObject({ token: refresh, token_type_hint: "refresh_token",
        client_id: clientId, client_secret: clientSecret });
      if (revoked) return new Response(null, { status: 400 });
      revoked = true;
      if (failRevoke) return new Response(null, { status: 503 });
      return new Response(null, { status: 200 });
    }
    expect(url.origin).toBe(crmOrigin);
    expect(url.pathname.startsWith(`${crm}/`)).toBe(true);
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    const method = init!.method!;
    operations.push({ method, path: url.pathname, query: Object.fromEntries(url.searchParams),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (method === "GET" && !url.pathname.endsWith("/9")) return Response.json(page);
    return Response.json(record, { status: method === "POST" ? 201 : 200 });
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({ db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    hubspot: { clientId, clientSecret, redirectUri: callback, encryptionKey: Buffer.alloc(32, 52).toString("base64url") },
    isEnabled: async (id, service) => id === owner && String(service) === "hubspot",
    isLegacyRetired: async (id, service) => id === owner && String(service) === "hubspot" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret, resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, provider, operations,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; },
    omitEmailScope: () => { grantedScopes = [...scopes]; },
    setPortal: (id: number) => { account = id; }, setUserLevel: (value: boolean) => { userLevel = value; },
    setRevokeFailure: (value: boolean) => { failRevoke = value; }, revoked: () => revoked,
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function authorize(f: Awaited<ReturnType<typeof fixture>>, label = "Work") {
  const started = await f.request("/connect", "POST", { service: "hubspot", label });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "hubspot", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://app.hubspot.com/oauth/authorize");
  expect(Object.fromEntries(consent.searchParams)).toMatchObject({ client_id: clientId, scope: scopes.join(" "), optional_scope: emailScope, redirect_uri: callback });
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(oauth + "/callback" + launch.search + "&code=fixture-code", { headers });
  expect((await finish()).status).toBe(403);
  return () => finish({ cookie });
}

async function connect(f: Awaited<ReturnType<typeof fixture>>, label = "Work") {
  const finish = await authorize(f, label);
  expect((await finish()).status).toBe(200);
  expect((await finish()).ok).toBe(false);
  const direct = (await f.db.listConnectedServices(f.owner)).find(row => row.account_label === label && row.pipedream_account_id.startsWith("matrix_hubspot_"));
  expect(direct).toMatchObject({ service: "hubspot", user_id: f.owner, account_label: label, account_email: accountEmail });
  return direct!;
}

it("runs the registered HubSpot actions and exact owner policies without Pipedream", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const binding = { service: "hubspot", connectionId: direct.id, label: "Work" };
    const data = async (result: Response) => {
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    const resources = [
      { singular: "contact", resource: "contacts", properties: { email: "new@example.test", firstname: "Sam" } },
      { singular: "company", resource: "companies", properties: { name: "Fixture", domain: "example.test" } },
      { singular: "deal", resource: "deals", properties: { dealname: "Fixture", pipeline: "default", dealstage: "appointmentscheduled", amount: "19.50" } },
    ];
    for (const { singular, resource, properties } of resources) {
      const id = { [`${singular}Id`]: "9" };
      const cursor = page.paging.next.after;
      expect(await data(await f.request("/read-call", "POST", { ...binding, action: `list_${resource}`, params: { cursor, limit: 3 } }))).toEqual(page);
      expect(f.operations.at(-1)).toEqual({ method: "GET", path: `${crm}/${resource}`, query: { after: "Zml4dHVyZQ==", limit: "3" } });
      expect(await data(await f.request("/read-call", "POST", { ...binding, action: `get_${singular}`, params: { ...id, properties: ["createdate", "hs_object_id"] } }))).toEqual(record);
      expect(f.operations.at(-1)).toEqual({ method: "GET", path: `${crm}/${resource}/9`, query: { properties: "createdate,hs_object_id" } });
      const write = { ...binding, action: `create_${singular}`, params: { properties } };
      expect((await f.request("/read-call", "POST", write)).status).toBe(403);
      expect(await data(await f.request("/call", "POST", write))).toEqual(record);
      expect(f.operations.at(-1)).toEqual({ method: "POST", path: `${crm}/${resource}`, query: {}, body: { properties } });
      expect(await data(await f.request("/call", "POST", { ...binding, action: `update_${singular}`, params: { ...id, properties } }))).toEqual(record);
      expect(f.operations.at(-1)).toEqual({ method: "PATCH", path: `${crm}/${resource}/9`, query: {}, body: { properties } });
    }
    const installedApp = { ...binding, galleryImport: true,
      accountBinding: { service: "hubspot", connectionId: direct.id, accountLabel: "Work", expectedEmail: accountEmail } };
    for (const activityType of ["notes", "calls", "emails", "meetings", "tasks"]) {
      const params = { activityType, cursor: page.paging.next.after, properties: ["hs_timestamp"], limit: 4 };
      expect(await data(await f.request("/read-call", "POST", { ...installedApp, action: "list_activities", params }))).toEqual(page);
      expect(f.operations.at(-1)).toEqual({ method: "GET", path: `${crm}/${activityType}`,
        query: { limit: "4", after: "Zml4dHVyZQ==", properties: "hs_timestamp" } });
    }
    const sent = f.operations.length;
    expect((await f.request("/read-call", "POST", { ...binding, action: "list_activities", params: { activityType: "../owners" } })).ok).toBe(false);
    expect((await f.request("/read-call", "POST", { ...installedApp, action: "list_contacts",
      accountBinding: { ...installedApp.accountBinding, expectedEmail: "other@example.test" } })).status).toBe(403);
    f.setActor(f.other);
    expect((await f.request("/read-call", "POST", { ...binding, action: "list_contacts" })).ok).toBe(false);
    expect(f.operations).toHaveLength(sent);
  } finally { await f.close(); }
});

it("binds introspected user-level grants to the selected portal and protects existing consent", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    expect((await f.request("/read-call", "POST", { service: "hubspot", action: "list_contacts", connectionId: direct.id, label: "Work" })).status).toBe(200);
    expect(new Headers(f.provider.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer refreshed-access");
    f.setPortal(678);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
    const second = await connect(f, "Other portal");
    expect(second.id).not.toBe(direct.id);
    f.setUserLevel(false);
    const finish = await authorize(f, "Broader installation");
    expect((await finish()).ok).toBe(false);
    expect((await f.db.listConnectedServices(f.owner)).map(row => row.id)).toEqual(expect.arrayContaining([direct.id, second.id]));
    expect(await f.db.listConnectedServices(f.owner)).toHaveLength(2);
  } finally { await f.close(); }
});

it("denies CRM email activity when the provider did not grant its read scope", async () => {
  const f = await fixture();
  try {
    f.omitEmailScope();
    const direct = await connect(f);
    const input = { service: "hubspot", action: "list_activities", connectionId: direct.id, label: "Work" };
    expect((await f.request("/read-call", "POST", { ...input, params: { activityType: "notes" } })).status).toBe(200);
    expect((await f.request("/read-call", "POST", { ...input, params: { activityType: "emails" } })).status).toBe(403);
    expect(f.operations.map(call => call.path)).toEqual([`${crm}/notes`]);
  } finally { await f.close(); }
});

it("retires legacy HubSpot and keeps both revocation paths precise and retryable", async () => {
  const revokeAccount = vi.fn().mockResolvedValue(undefined);
  const createConnectToken = vi.fn();
  const listAccounts = vi.fn(async () => [{ id: "late-sync", app: "hubspot", email: accountEmail }]);
  const f = await fixture({ revokeAccount, createConnectToken, listAccounts, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "hubspot", pipedreamAccountId: "fixture-legacy-hubspot",
      accountLabel: "Work", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    const synced = await f.request("/sync", "POST");
    expect(synced.status).toBe(200);
    expect(await synced.json()).toMatchObject({ synced: 0 });
    const payload = JSON.stringify({ external_user_id: "fixture-owner", account_id: "late-webhook", app: "hubspot", email: accountEmail });
    const signature = createHmac("sha256", webhookSecret).update(payload).digest("hex");
    const callback = await f.app.request("/webhook/connected", { method: "POST",
      headers: { "content-type": "application/json", "x-pd-signature": signature }, body: payload });
    expect(callback.status).toBe(200);
    expect(await f.db.listConnectedServices(f.owner)).toHaveLength(2);
    expect((await f.request("/call", "POST", { service: "hubspot", action: "list_contacts", label: "Work", connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-hubspot"]]);
    f.setRevokeFailure(true);
    expect((await f.request(`/${direct.id}`, "DELETE")).ok).toBe(false);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "hubspot", direct.id)).toMatchObject({ revoking: true });
    expect((await f.request("/read-call", "POST", { service: "hubspot", action: "list_contacts", connectionId: direct.id, label: "Work" })).ok).toBe(false);
    // The provider may finish revocation before the response reaches Matrix.
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revoked()).toBe(true);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "hubspot", direct.id)).toBeNull();
  } finally { await f.close(); }
});
