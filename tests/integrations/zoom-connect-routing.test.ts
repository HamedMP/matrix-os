import { createHmac } from "node:crypto";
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
const callback = `${origin}${prefix}/zoom/oauth/callback`;
const webhookSecret = "fixture-zoom-webhook";
const client = "fixture-zoom-client";
const clientSecret = "fixture-zoom-secret";
const zoomUser = "zoom-owner";
const zoomAccount = "_zoom-organization";
const scopes = ["user:read:user", "meeting:read:list_meetings", "meeting:read:meeting", "meeting:write:meeting"];
const meeting = { id: 34567890, join_url: "https://zoom.us/j/34567890", topic: "Planning" };
const page = { meetings: [meeting], next_page_token: "provider-next", page_size: 10 };
const startTime = "2031-02-01T10:00:00Z";
const requestBody = { type: 2, topic: "Planning", start_time: startTime, duration: 45, timezone: "UTC" };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "zoom_owner", handle: "zoom-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "zoom-owner" })).id;
  const other = (await db.createUser({ clerkId: "zoom_other", handle: "zoom-other", displayName: "Other",
    email: "other@example.test", containerId: "zoom-other" })).id;
  let actor = owner;
  let retired = false;
  let account = zoomAccount;
  let rotation = 0;
  let revoked = false;
  let failRevoke = false;
  let rateLimitRefresh = false;
  let profileUnavailable = false;
  let nextScopes = scopes;
  let pauseProfile: (() => Promise<void>) | undefined;
  const operations: Array<{ method: string; path: string; query?: Record<string, string>; body?: unknown }> = [];
  const fetcher = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    const headers = new Headers(init?.headers);
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    if (url.origin === "https://zoom.us") {
      expect(url.search).toBe("");
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toBe(`Basic ${Buffer.from(`${client}:${clientSecret}`).toString("base64")}`);
      const args = Object.fromEntries(new URLSearchParams(String(init?.body)));
      if (url.pathname === "/oauth/revoke") {
        expect(args).toEqual({ token: `access-${rotation}` });
        if (failRevoke) { failRevoke = false; return new Response(null, { status: 503 }); }
        revoked = true;
        return Response.json({ status: "success" });
      }
      expect(url.pathname).toBe("/oauth/token");
      if (args.grant_type === "refresh_token") {
        if (rateLimitRefresh) {
          rateLimitRefresh = false;
          return new Response(null, { status: 429 });
        }
        if (args.refresh_token !== `refresh-${rotation}`) return Response.json({ error: "invalid_grant" }, { status: 400 });
        if (revoked) return Response.json({ error: "invalid_grant", reason: "Invalid refresh token" }, { status: 400 });
      } else {
        expect(args).toEqual({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: callback });
        revoked = false;
      }
      rotation++;
      return Response.json({ access_token: `access-${rotation}`, refresh_token: `refresh-${rotation}`, token_type: "bearer",
        expires_in: 3600, scope: nextScopes.join(" ") });
    }
    expect(url.origin).toBe("https://api.zoom.us");
    expect(headers.get("authorization")).toBe(`Bearer access-${rotation}`);
    if (url.pathname === "/v2/users/me") {
      expect(init?.method).toBe("GET");
      await pauseProfile?.();
      if (profileUnavailable) return new Response(null, { status: 503 });
      return Response.json({ id: zoomUser, account_id: account, email: "owner@example.test", display_name: "Zoom Owner" });
    }
    operations.push({ method: init!.method!, path: url.pathname,
      ...(url.search && { query: Object.fromEntries(url.searchParams) }), ...(init?.body && { body: JSON.parse(String(init.body)) }) });
    if (url.pathname === "/v2/users/me/meetings") return Response.json(init?.method === "GET" ? page : meeting);
    expect(url.pathname).toBe("/v2/meetings/34567890");
    return Response.json(meeting);
  });
  vi.stubGlobal("fetch", fetcher);
  const configured = await createConfiguredGoogleWorkspace({ db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    zoom: { clientId: client, clientSecret, redirectUri: callback, webhookSecret, encryptionKey: Buffer.alloc(32, 91).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "zoom",
    isLegacyRetired: async (id, service) => id === owner && service === "zoom" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, operations, fetcher, revoked: () => revoked,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; },
    setAccount: (id: string) => { account = id; }, failRevoke: () => { failRevoke = true; },
    revokeRemotely: () => { revoked = true; },
    rateLimitNextRefresh: () => { rateLimitRefresh = true; },
    setProfileUnavailable: (value: boolean) => { profileUnavailable = value; },
    setScopes: (newScopes: string[]) => { nextScopes = newScopes; },
    holdProfile: () => {
      let signalArrival: () => void = () => {};
      let release: () => void = () => {};
      const arrived = new Promise<void>(resolve => { signalArrival = resolve; });
      const blocked = new Promise<void>(resolve => { release = resolve; });
      pauseProfile = async () => {
        pauseProfile = undefined;
        signalArrival();
        await blocked;
      };
      return { arrived, release };
    }, close: async () => { await configured.close(); await db.destroy(); } };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function beginConnect(f: Fixture) {
  const started = await f.request("/connect", "POST", { service: "zoom", label: "Zoom Work" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "zoom", origin)).toBe(true);
  const start = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(start)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(start);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://zoom.us/oauth/authorize");
  expect(Object.fromEntries(consent.searchParams)).toEqual({ client_id: client, redirect_uri: callback,
    response_type: "code", state: launch.searchParams.get("state") });
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(`/zoom/oauth/callback${launch.search}&code=fixture-code`, { headers });
  expect((await finish()).status).toBe(403);
  return () => finish({ cookie });
}

async function connect(f: Fixture, expected = 200) {
  const finish = await beginConnect(f);
  expect((await finish()).status).toBe(expected);
  expect((await finish()).ok).toBe(false);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_zoom_"));
  if (expected === 200) expect(direct).toMatchObject({ service: "zoom", user_id: f.owner, account_label: "Zoom Work" });
  return direct!;
}

it("runs the three Zoom actions with the exact selected owner and existing action envelopes without Pipedream", async () => {
  const f = await fixture();
  try {
    f.setScopes([...scopes, "meeting:write:meeting:admin"]);
    expect(await connect(f, 502)).toBeUndefined();
    f.setScopes(scopes);
    const direct = await connect(f);
    const base = { service: "zoom", connectionId: direct.id, label: "Zoom Work" };
    const read = { ...base, action: "list_meetings", params: { limit: 10, cursor: "cursor+/=" } };
    const write = { ...base, action: "create_meeting", params: { topic: "Planning", startTime, duration: 45 } };
    const data = async (result: Response) => {
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    expect(await data(await f.request("/read-call", "POST", { ...read, galleryImport: true,
      accountBinding: { service: "zoom", connectionId: direct.id, accountLabel: "Zoom Work", expectedEmail: "owner@example.test" } }))).toEqual(page);
    expect(await data(await f.request("/read-call", "POST", { ...base, action: "get_meeting", params: { meetingId: "34567890" } }))).toEqual(meeting);
    expect((await f.request("/read-call", "POST", write)).status).toBe(403);
    f.setActor(f.other);
    expect((await f.request("/read-call", "POST", read)).ok).toBe(false);
    f.setActor(f.owner);
    expect(await data(await f.request("/call", "POST", write))).toEqual(meeting);
    expect(f.operations).toEqual([
      { method: "GET", path: "/v2/users/me/meetings", query: { page_size: "10", next_page_token: "cursor+/=" } },
      { method: "GET", path: "/v2/meetings/34567890" },
      { method: "POST", path: "/v2/users/me/meetings", body: requestBody },
    ]);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    f.setAccount("foreign-zoom-account");
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request("/read-call", "POST", read)).ok).toBe(false);
  } finally { await f.close(); }
});

it("retries owner disconnect and denies retired Pipedream actions and late sync imports", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn();
  const listAccounts = vi.fn(async () => [{ id: "legacy-late-zoom", app: { name_slug: "zoom" } }]);
  const f = await fixture({ revokeAccount, createConnectToken, listAccounts, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "zoom", pipedreamAccountId: "legacy-zoom", accountLabel: "Legacy", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    expect((await f.request("/call", "POST", { service: "zoom", action: "list_meetings", connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request("/sync", "POST")).status).toBe(200);
    expect((await f.db.listConnectedServices(f.owner)).map(row => row.pipedream_account_id)).not.toContain("legacy-late-zoom");
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["legacy-zoom"], ["legacy-zoom"]]);
    f.failRevoke();
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(502);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "zoom", direct.id)).toMatchObject({ revoking: true });
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revoked()).toBe(true);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "zoom", direct.id)).toBeNull();
  } finally { await f.close(); }
});

function signedWebhook(f: Fixture, body: unknown, key = webhookSecret) {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const digest = createHmac("sha256", key).update(`v0:${timestamp}:${raw}`).digest("hex");
  return f.app.request("/webhook/zoom/deauthorized", { method: "POST", headers: { "content-type": "application/json",
    "x-zm-request-timestamp": timestamp, "x-zm-signature": `v0=${digest}` }, body: raw });
}

function deauthorizationEvent() {
  const eventTime = Date.now();
  return { event: "app_deauthorized", event_ts: eventTime,
    payload: { account_id: zoomAccount, user_id: zoomUser, client_id: client, deauthorization_time: new Date(eventTime).toISOString() } };
}

it("authenticates deauthorization and removes only the exact grant that existed at event time", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const payload = deauthorizationEvent();
    const plainToken = "zoom-fixture-challenge";
    const validation = await signedWebhook(f, { event: "endpoint.url_validation", payload: { plainToken } });
    expect(await validation.json()).toEqual({ plainToken, encryptedToken: createHmac("sha256", webhookSecret).update(plainToken).digest("hex") });
    expect((await signedWebhook(f, payload, "forged")).status).toBe(401);
    expect((await signedWebhook(f, { ...payload, payload: { ...payload.payload, client_id: "foreign-client" } })).status).toBe(403);
    expect((await signedWebhook(f, { ...payload, payload: { ...payload.payload, account_id: "foreign-account" } })).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "zoom", direct.id)).not.toBeNull();
    expect((await signedWebhook(f, payload)).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "zoom", direct.id)).toBeNull();
    const reconnected = await connect(f);
    expect((await signedWebhook(f, payload)).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "zoom", reconnected.id)).not.toBeNull();
  } finally { await f.close(); }
});


it("fences an in-flight consent whose profile returns after an authenticated uninstall", async () => {
  const f = await fixture();
  const hold = f.holdProfile();
  try {
    const finish = await beginConnect(f);
    const callback = finish();
    await hold.arrived;
    try {
      expect((await signedWebhook(f, deauthorizationEvent())).status).toBe(200);
    } finally { hold.release(); }
    expect((await callback).status).toBe(502);
    expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
    expect((await connect(f)).service).toBe("zoom");
  } finally { hold.release(); await f.close(); }
});


it("classifies a previously expired Zoom grant as native for owner deletion", async () => {
  const { db } = await createTestPlatformDb();
  const userId = "11111111-1111-4111-8111-111111111111";
  const connectionId = "22222222-2222-4222-8222-222222222222";
  try {
    await sql`INSERT INTO users (id,clerk_id,handle,display_name,email,container_id)
      VALUES (${userId},'user_zoom','zoom','Owner','owner@example.test','zoom')`.execute(db.executor);
    await sql`CREATE TABLE connected_services (id UUID PRIMARY KEY,user_id UUID,service TEXT,pipedream_account_id TEXT,status TEXT)`.execute(db.executor);
    await sql`INSERT INTO connected_services VALUES (${connectionId},${userId},'zoom',${"matrix_zoom_" + connectionId},'expired')`.execute(db.executor);
    const revoke = vi.fn(async () => true);
    await createAccountDeletionAdapters({ db, clerkSecretKey: "fixture", r2PrefixRoot: "sync", googleWorkspace: { revoke } })
      .integrations({ clerkUserId: "user_zoom", appleTokens: [] });
    expect(revoke).toHaveBeenCalledExactlyOnceWith(userId, "zoom", connectionId);
  } finally { await destroyTestPlatformDb(db); }
});

it("revokes a Zoom replacement token even if the profile endpoint is unavailable", async () => {
  const clock = vi.spyOn(Date, "now");
  const f = await fixture();
  try {
    const direct = await connect(f);
    clock.mockReturnValue(Date.now() + 3_601_000);
    f.setProfileUnavailable(true);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revoked()).toBe(true);
    expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
  } finally {
    clock.mockRestore();
    await f.close();
  }
});


it("disconnects an expired Zoom grant that was already revoked upstream", async () => {
  const clock = vi.spyOn(Date, "now");
  const f = await fixture();
  try {
    const direct = await connect(f);
    clock.mockReturnValue(Date.now() + 3_601_000);
    f.revokeRemotely();
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "zoom", direct.id)).toBeNull();
  } finally { clock.mockRestore(); await f.close(); }
});


it("retries Zoom disconnect after a rate-limited cleanup request and access expiry", async () => {
  const clock = vi.spyOn(Date, "now");
  const f = await fixture();
  try {
    const direct = await connect(f);
    f.rateLimitNextRefresh();
    const disconnect = () => f.request(`/${direct.id}`, "DELETE");
    expect((await disconnect()).status).toBe(502);
    expect(f.revoked()).toBe(true);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    clock.mockReturnValue(Date.now() + 3_601_000);
    expect((await disconnect()).status).toBe(200);
  } finally { clock.mockRestore(); await f.close(); }
});


it.each(["lost response", "HTTP 503"] as const)("retains Zoom cleanup when rotation returned $0", async failure => {
  const clock = vi.spyOn(Date, "now");
  const f = await fixture();
  try {
    const direct = await connect(f);
    clock.mockReturnValue(Date.now() + 3_601_000);
    const exchange = f.fetcher.getMockImplementation()!;
    f.fetcher.mockImplementationOnce(async (...args) => {
      expect((await exchange(...args)).ok).toBe(true);
      if (failure === "HTTP 503") return new Response(null, { status: 503 });
      throw new Error("fixture rotation response lost");
    });
    const disconnect = () => f.request(`/${direct.id}`, "DELETE");
    expect((await disconnect()).status).toBe(502);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    expect((await disconnect()).status).toBe(502);
    expect(f.revoked()).toBe(false);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "zoom", direct.id)).toMatchObject({
      revoking: true, revocationRotationPending: true,
    });
  } finally { clock.mockRestore(); await f.close(); }
});
