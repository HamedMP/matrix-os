import { sql } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createAccountDeletionAdapters } from "../../packages/platform/src/account-deletion/adapters.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const path = "/stripe/oauth";
const callback = `${origin}${prefix}${path}/callback`;
const apiKey = ["rk", "test", "fixtureOAuthKeyOnly"].join("_");
const stripeAccount = "acct_FixtureOwner";
const stripeClientId = "ca_FixtureInstallClient";
const catalog = "/available";
const output = { object: "list", data: [{ id: "fixture1", livemode: false }], has_more: true };
const updated = { id: "cus_FixtureCustomer", object: "customer", livemode: false, name: "Customer" };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_stripe", handle: "stripe-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "stripe-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_stripe", handle: "stripe-other", displayName: "Other",
    email: "other@example.test", containerId: "stripe-other" })).id;
  let actor = owner;
  let enabled = true;
  let retired = false;
  let account = stripeAccount;
  let livemode = false;
  let rotation = 0;
  let lostWriteResult = false;
  let actionStatus = 200;
  const operations: Array<{ method: string; resource: string; body?: Record<string, string> }> = [];
  const exchanges: Array<Record<string, string>> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    const headers = new Headers(init?.headers);
    expect(url.origin).toBe("https://api.stripe.com");
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    expect(headers.get("stripe-account")).toBeNull();
    if (url.pathname === "/v1/oauth/token") {
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toBe(`Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`);
      expect(headers.get("content-type")).toBe("application/x-www-form-urlencoded");
      const params = Object.fromEntries(new URLSearchParams(String(init?.body)));
      exchanges.push(params);
      if (params.grant_type === "refresh_token") {
        expect(params).toEqual({ grant_type: "refresh_token", refresh_token: `fixture-refresh-${rotation}` });
        rotation++;
      } else {
        expect(params).toEqual({ grant_type: "authorization_code", code: "ac_FixtureApproval" });
      }
      return Response.json({ access_token: `fixture-access-${rotation}`, refresh_token: `fixture-refresh-${rotation}`,
        stripe_user_id: account, livemode, token_type: "bearer", scope: "stripe_apps" });
    }
    expect(headers.get("authorization")).toBe(`Basic ${Buffer.from(`fixture-access-${rotation}:`).toString("base64")}`);
    expect(headers.get("stripe-version")).toBeNull();
    const method = init!.method!;
    if (method === "POST") {
      expect(headers.get("content-type")).toBe("application/x-www-form-urlencoded");
      operations.push({ method, resource: url.pathname, body: Object.fromEntries(new URLSearchParams(String(init?.body))) });
      return lostWriteResult ? new Response("broken", { status: 200 }) : Response.json(updated);
    }
    expect(init?.body).toBeUndefined();
    operations.push({ method, resource: url.pathname + url.search });
    if (actionStatus === 401) return Response.json({ error: { message: "fixture-token-must-not-leak" } }, { status: 401 });
    if (url.pathname === "/v1/balance") return Response.json({ object: "balance", livemode: false, available: [], pending: [] });
    if (url.pathname.startsWith("/v1/customers/")) return Response.json(updated);
    return Response.json(output);
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({ db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    stripe: { clientId: stripeClientId, developerKey: apiKey, redirectUri: callback,
      encryptionKey: Buffer.alloc(32, 43).toString("base64url") },
    isEnabled: async (id, service) => enabled && id === owner && service === "stripe",
    isLegacyRetired: async (id, service) => retired && id === owner && service === "stripe",
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (route: string, method: string, body?: unknown) => app.request(route, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, provider, operations, exchanges,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; }, disable: () => { enabled = false; },
    setAccount: (id: string) => { account = id; }, live: () => { livemode = true; },
    loseWriteResult: () => { lostWriteResult = true; }, expireToken: () => { actionStatus = 401; },
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function prepareConnection(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "stripe", label: "Shop test" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "stripe", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  expect(browser.headers.get("cache-control")).toBe("no-store");
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://marketplace.stripe.com/oauth/v2/authorize");
  expect(Object.fromEntries(consent.searchParams)).toEqual({ client_id: stripeClientId,
    redirect_uri: callback, state: launch.searchParams.get("state") });
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(path + "/callback" + launch.search + "&code=ac_FixtureApproval", { headers });
  expect((await finish()).status).toBe(403);
  return () => finish({ cookie });
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const finish = await prepareConnection(f);
  expect((await finish()).status).toBe(200);
  expect((await finish()).ok).toBe(false);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_stripe_"));
  expect(direct).toMatchObject({ service: "stripe", user_id: f.owner, account_label: "Shop test", account_email: null });
  return direct!;
}

it("runs the exact Stripe action catalog on the owner's installed Stripe App without Pipedream", async () => {
  const f = await fixture();
  try {
    const available = await f.app.request(catalog);
    expect(available.status).toBe(200);
    const services = await available.json();
    expect(services.find((service: { id: string }) => service.id === "stripe")?.authType).toBe("oauth");
    const direct = await connect(f);
    const account = { service: "stripe", connectionId: direct.id, label: "Shop test" };
    const run = (action: string, params = {}, route = "/read-call") => f.request(route, "POST", { ...account, action, params });
    const balance = { object: "balance", livemode: false, available: [], pending: [] };
    const entries = [
      ["list_payouts", { startingAfter: "po_Start" }, "/v1/payouts?limit=25&starting_after=po_Start", output],
      ["list_refunds", { chargeId: "ch_Filter" }, "/v1/refunds?limit=25&charge=ch_Filter", output],
      ["list_charges", { customerId: "cus_Filter" }, "/v1/charges?limit=25&customer=cus_Filter", output],
      ["list_balance_transactions", { payoutId: "po_Filter" }, "/v1/balance_transactions?limit=25&payout=po_Filter", output],
      ["list_customers", {}, "/v1/customers?limit=10", output],
      ["get_customer", { customerId: "cus_FixtureCustomer" }, "/v1/customers/cus_FixtureCustomer", updated],
      ["list_subscriptions", { customerId: "cus_Filter" }, "/v1/subscriptions?customer=cus_Filter&limit=10", output],
      ["list_invoices", { limit: 3 }, "/v1/invoices?limit=3", output],
      ["list_payment_intents", {}, "/v1/payment_intents?limit=10", output],
      ["get_balance", {}, "/v1/balance", balance],
    ] as const;
    for (const [action, params, resource, expected] of entries) {
      const result = await run(action, params);
      expect(result.status, action).toBe(200);
      expect((await result.json()).data).toEqual(expected);
      expect(f.operations.at(-1)).toEqual({ method: "GET", resource });
    }
    const pinned = { ...account, action: "get_balance", galleryImport: true,
      accountBinding: { service: "stripe", connectionId: direct.id, accountLabel: "Shop test", expectedEmail: null } };
    expect(await (await f.request("/read-call", "POST", pinned)).json()).toMatchObject({ data: balance });
    expect((await f.request("/read-call", "POST", { ...pinned,
      accountBinding: { ...pinned.accountBinding, expectedEmail: "another@example.test" } })).status).toBe(403);
    expect(f.operations.pop()).toEqual({ method: "GET", resource: "/v1/balance" });
    const create = { name: "Customer", metadata: { origin: "Matrix" } };
    expect((await run("create_customer", create)).status).toBe(403);
    expect((await run("get_customer", { customerId: ".." })).ok).toBe(false);
    f.setActor(f.other);
    expect((await run("get_balance")).ok).toBe(false);
    f.setActor(f.owner);
    expect(await (await run("create_customer", create, "/call")).json()).toMatchObject({ data: updated });
    expect(f.operations.at(-1)).toEqual({ method: "POST", resource: "/v1/customers", body: { name: "Customer", "metadata[origin]": "Matrix" } });
    const patch = { customerId: "cus_FixtureCustomer", metadata: { origin: "" } };
    f.loseWriteResult();
    expect(await (await run("update_customer", patch, "/call")).json()).toMatchObject({ data: { status: "completed", resultWithheld: true } });
    expect(f.operations.at(-1)).toEqual({ method: "POST", resource: "/v1/customers/cus_FixtureCustomer", body: { "metadata[origin]": "" } });
    expect(f.operations).toHaveLength(12);
    expect((await run("create_refund", {}, "/call")).ok).toBe(false);
    expect(f.operations).toHaveLength(12);
  } finally { await f.close(); }
});

it("keeps installation mode and rotating tokens bound to one Stripe account", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const grant = await f.db.googleWorkspaceStore!.getGrant(f.owner, "stripe", direct.id);
    expect(grant?.subject).toBe(`${stripeAccount}:test`);
    expect(grant?.encrypted).not.toContain("fixture-refresh");
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    f.setAccount("acct_OtherAccount");
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
    f.live();
    expect((await (await prepareConnection(f))()).ok).toBe(false);
    expect(await f.db.getConnectedService(direct.id)).toMatchObject({ status: "expired" });
    expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
    f.disable();
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "stripe", direct.id)).toBeNull();
    expect(f.exchanges).toHaveLength(5);
  } finally { await f.close(); }
});

it("keeps legacy use and cleanup deliberate and refuses silent fallback after retirement", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn();
  const f = await fixture({ revokeAccount, createConnectToken, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "stripe", pipedreamAccountId: "fixture-legacy-stripe",
      accountLabel: "Shop test", scopes: [] });
    const direct = await connect(f);
    f.retire();
    expect(createConnectToken).not.toHaveBeenCalled();
    expect((await f.request("/read-call", "POST", { service: "stripe", action: "get_balance", label: "Shop test", connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-stripe"], ["fixture-legacy-stripe"]]);
    f.expireToken();
    const result = await f.request("/read-call", "POST", { service: "stripe", action: "get_balance", label: "Shop test", connectionId: direct.id });
    expect(result.status).toBe(409);
    expect(JSON.stringify(await result.json())).not.toContain("fixture-token-must-not-leak");
    f.disable();
    const services = await (await f.app.request(catalog)).json();
    expect(services.find((service: { id: string }) => service.id === "stripe")?.authType).toBe("keys");
  } finally { await f.close(); }
});


it("selects expired native Stripe grants for Matrix account deletion", async () => {
  const { db } = await createTestPlatformDb();
  const userId = "11111111-1111-4111-8111-111111111111";
  const connectionId = "22222222-2222-4222-8222-222222222222";
  try {
    await sql`INSERT INTO users (id,clerk_id,handle,display_name,email,container_id)
      VALUES (${userId},'user_stripe','stripe','Owner','owner@example.test','stripe')`.execute(db.executor);
    await sql`CREATE TABLE connected_services (id UUID PRIMARY KEY,user_id UUID,service TEXT,pipedream_account_id TEXT,status TEXT)`.execute(db.executor);
    await sql`INSERT INTO connected_services VALUES (${connectionId},${userId},'stripe',${"matrix_stripe_" + connectionId},'expired')`.execute(db.executor);
    const revoke = vi.fn(async () => true);
    await createAccountDeletionAdapters({ db, clerkSecretKey: "fixture", r2PrefixRoot: "sync", googleWorkspace: { revoke } })
      .integrations({ clerkUserId: "user_stripe", appleTokens: [] });
    expect(revoke).toHaveBeenCalledExactlyOnceWith(userId, "stripe", connectionId);
  } finally { await destroyTestPlatformDb(db); }
});
