import { createHash, createHmac } from "node:crypto";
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
const oauthPath = "/twitter/oauth";
const callback = origin + prefix + oauthPath + "/callback";
const subject = "1524023321900123456";
const clientId = "fixture-x-client";
const clientSecret = "fixture-x-secret";
const webhookSecret = "fixture-x-webhook-secret";
const scopes = ["tweet.read", "users.read", "tweet.write", "offline.access"];
const profile = { data: { id: subject, name: "Fixture Owner", username: "MatrixFixture" } };
const result = { data: [{ id: "1789044281880123456", text: "Fixture result" }], meta: { next_token: "provider-next" } };
const posted = { data: { id: "1789044281880123457", text: "Approved fixture post" } };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_x", handle: "x-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "x-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_x", handle: "x-other", displayName: "Other",
    email: "other@example.test", containerId: "x-other" })).id;
  let actor = owner;
  let retired = false;
  let challenge = "";
  let version = 0;
  let providerIdentity = subject;
  let revokeUnavailable = false;
  let grantedScopes = scopes;
  const revocations: string[] = [];
  let profileUnavailable = false;
  const requests: Array<{ path: string; query: Record<string, string>; body?: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    const headers = new Headers(init?.headers);
    expect(url.origin).toBe("https://api.x.com");
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    if (url.pathname === "/2/oauth2/token" || url.pathname === "/2/oauth2/revoke") {
      expect(init?.method).toBe("POST");
      expect(headers.get("content-type")).toBe("application/x-www-form-urlencoded");
      expect(headers.get("authorization")).toBe(`Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`);
      const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
      if (url.pathname.endsWith("/revoke")) {
        revocations.push(body.token!);
        if (revokeUnavailable) return new Response(null, { status: 503 });
        return new Response(null, { status: 200 });
      }
      if (body.grant_type === "refresh_token") {
        expect(body).toEqual({ grant_type: "refresh_token", refresh_token: `fixture-refresh-${version}` });
        version += 1;
      } else {
        expect(body).toMatchObject({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: callback });
        expect(createHash("sha256").update(body.code_verifier!).digest("base64url")).toBe(challenge);
      }
      return Response.json({ access_token: `fixture-access-${version}`, refresh_token: `fixture-refresh-${version}`,
        expires_in: 7200, token_type: "bearer", scope: grantedScopes.join(" ") });
    }
    expect(headers.get("authorization")).toBe(`Bearer fixture-access-${version}`);
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), ...(body === undefined ? {} : { body }) });
    if (url.pathname === "/2/users/me") return profileUnavailable ? new Response(null, { status: 503 })
      : Response.json({ data: { ...profile.data, id: providerIdentity } });
    if (url.pathname === "/2/users/by/username/MatrixFixture") return Response.json(profile);
    if (url.pathname === "/2/tweets") {
      expect(init?.method).toBe("POST");
      expect(headers.get("content-type")).toBe("application/json");
      return Response.json(posted, { status: 201 });
    }
    expect([`/2/users/${subject}/tweets`, "/2/tweets/search/recent"]).toContain(url.pathname);
    return Response.json(result);
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({ db,
    twitter: { clientId, clientSecret, redirectUri: callback, encryptionKey: Buffer.alloc(32, 43).toString("base64url") },
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "twitter",
    isLegacyRetired: async (id, service) => id === owner && service === "twitter" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret, resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { db, owner, other, app, request, provider, requests, revocations,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; },
    setProfileUnavailable: (value: boolean) => { profileUnavailable = value; },
    setChallenge: (value: string) => { challenge = value; }, setIdentity: (id: string) => { providerIdentity = id; },
    setScopes: (value: string[]) => { grantedScopes = value; }, setRevokeUnavailable: (value: boolean) => { revokeUnavailable = value; },
    close: async () => { await configured.close(); await db.destroy(); },
  };
}

async function consent(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "twitter", label: "Work X" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "twitter", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const target = new URL(browser.headers.get("location")!);
  expect(target.origin + target.pathname).toBe("https://x.com/i/oauth2/authorize");
  expect(Object.fromEntries(target.searchParams)).toMatchObject({ client_id: clientId,
    redirect_uri: callback, scope: scopes.join(" "), code_challenge_method: "S256" });
  f.setChallenge(target.searchParams.get("code_challenge")!);
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(oauthPath + "/callback" + launch.search + "&code=fixture-code", { headers });
  expect((await finish()).status).toBe(403);
  return { finish, cookie };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const { finish, cookie } = await consent(f);
  expect((await finish({ cookie })).status).toBe(200);
  expect((await finish({ cookie })).ok).toBe(false);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_twitter_"));
  expect(direct).toMatchObject({ service: "twitter", user_id: f.owner, account_label: "Work X", account_email: null });
  return direct!;
}

it("runs the four existing X reads and one post with exact delegated credentials and response envelopes", async () => {
  const f = await fixture();
  try {
    const selected = await connect(f);
    const input = { service: "twitter", connectionId: selected.id, label: "Work X" };
    const read = async (action: string, params?: Record<string, unknown>) => {
      const response = await f.request("/read-call", "POST", { ...input, action, params });
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    const installedApp = await f.request("/read-call", "POST", { service: "twitter", label: "Work X", galleryImport: true,
      accountBinding: { service: "twitter", connectionId: selected.id, accountLabel: "Work X", expectedEmail: null }, action: "get_authenticated_user" });
    expect(installedApp.status).toBe(200);
    expect((await installedApp.json()).data).toEqual(profile);
    expect(await read("get_user_by_username", { username: "MatrixFixture" })).toEqual(profile);
    expect(await read("list_user_posts", { userId: subject, maxResults: 5 })).toEqual(result);
    expect(await read("search_recent_posts", { query: "from:MatrixFixture", nextToken: "fixture-cursor", maxResults: 12 })).toEqual(result);
    const write = { ...input, action: "create_post", params: { text: posted.data.text, replyToPostId: result.data[0]!.id } };
    const callsBefore = f.provider.mock.calls.length;
    expect((await f.request("/read-call", "POST", write)).status).toBe(403);
    expect((await f.request("/call", "POST", { ...write, params: { ...write.params, replyToPostId: "../other" } })).ok).toBe(false);
    f.setActor(f.other);
    expect((await f.request("/call", "POST", write)).ok).toBe(false);
    expect(f.provider).toHaveBeenCalledTimes(callsBefore);
    f.setActor(f.owner);
    const published = await f.request("/call", "POST", write);
    expect(published.status).toBe(200);
    expect((await published.json()).data).toEqual(posted);
    expect(f.requests.slice(1)).toEqual([
      { path: "/2/users/me", query: { "user.fields": "created_at,description,location,profile_image_url,protected,public_metrics,url,verified" } },
      { path: "/2/users/by/username/MatrixFixture", query: { "user.fields": "created_at,description,location,profile_image_url,protected,public_metrics,url,verified" } },
      { path: `/2/users/${subject}/tweets`, query: { max_results: "5", "tweet.fields": "author_id,conversation_id,created_at,lang,public_metrics,referenced_tweets" } },
      { path: "/2/tweets/search/recent", query: { query: "from:MatrixFixture", max_results: "12", next_token: "fixture-cursor",
        "tweet.fields": "author_id,conversation_id,created_at,lang,public_metrics,referenced_tweets", expansions: "author_id",
        "user.fields": "name,profile_image_url,username,verified" } },
      { path: "/2/tweets", query: {}, body: { text: posted.data.text, reply: { in_reply_to_tweet_id: result.data[0]!.id } } },
    ]);
    expect((await f.request(`/${selected.id}/refresh`, "POST")).status).toBe(200);
    expect(await read("get_authenticated_user")).toEqual(profile);
    f.setIdentity("123");
    expect((await f.request(`/${selected.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request("/call", "POST", write)).ok).toBe(false);
  } finally { await f.close(); }
});

it("refuses an X grant missing write permission before any resource request", async () => {
  const f = await fixture();
  try {
    f.setScopes(scopes.filter(scope => scope !== "tweet.write"));
    const { finish, cookie } = await consent(f);
    expect((await finish({ cookie })).ok).toBe(false);
    expect(f.requests).toEqual([]);
    expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
  } finally { await f.close(); }
});

it("blocks retired X use and retries both native and Pipedream disconnect explicitly", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn(async () => ({ connectLinkUrl: "https://pipedream.example.test/connect" }));
  const listAccounts = vi.fn(async () => [{ id: "late-sync", app: "twitter", email: "owner@example.test" }]);
  const f = await fixture({ revokeAccount, createConnectToken, listAccounts,
    getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "twitter", pipedreamAccountId: "fixture-legacy-x",
      accountLabel: "Work X", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    expect((await f.request("/call", "POST", { service: "twitter", action: "get_authenticated_user", label: "Work X", connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect(await (await f.request("/sync", "POST")).json()).toMatchObject({ synced: 0 });
    expect(listAccounts).toHaveBeenCalledOnce();
    const body = JSON.stringify({ external_user_id: "fixture-owner", account_id: "late-webhook", app: "twitter" });
    const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
    expect((await f.app.request("/webhook/connected", { method: "POST", headers: { "x-pd-signature": signature }, body })).status).toBe(200);
    expect((await f.db.listConnectedServices(f.owner)).map(row => row.pipedream_account_id).sort()).toEqual(
      [direct.pipedream_account_id, legacy.pipedream_account_id].sort());
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-x"], ["fixture-legacy-x"]]);
    f.setRevokeUnavailable(true);
    expect((await f.request(`/${direct.id}`, "DELETE")).ok).toBe(false);
    expect((await f.request("/read-call", "POST", { service: "twitter", action: "get_authenticated_user", label: "Work X", connectionId: direct.id })).ok).toBe(false);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    f.setRevokeUnavailable(false);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revocations).toEqual(["fixture-refresh-0", "fixture-refresh-0", "fixture-access-0"]);
    expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
  } finally { await f.close(); }
});

it("routes owner account deletion through the native X grant revoker", async () => {
  const { db } = await createTestPlatformDb();
  const userId = "11111111-1111-4111-8111-111111111111";
  const connectionId = "22222222-2222-4222-8222-222222222222";
  try {
    await sql`INSERT INTO users (id,clerk_id,handle,display_name,email,container_id)
      VALUES (${userId},'user_x','x-owner','Owner','owner@example.test','x-owner')`.execute(db.executor);
    await sql`CREATE TABLE connected_services (id UUID PRIMARY KEY,user_id UUID,service TEXT,pipedream_account_id TEXT,status TEXT)`.execute(db.executor);
    await sql`INSERT INTO connected_services VALUES (${connectionId},${userId},'twitter',${"matrix_twitter_" + connectionId},'expired')`.execute(db.executor);
    const revoke = vi.fn(async () => true);
    await createAccountDeletionAdapters({ db, clerkSecretKey: "fixture", r2PrefixRoot: "sync", googleWorkspace: { revoke } })
      .integrations({ clerkUserId: "user_x", appleTokens: [] });
    expect(revoke).toHaveBeenCalledExactlyOnceWith(userId, "twitter", connectionId);
  } finally { await destroyTestPlatformDb(db); }
});

it("revokes the X replacement pair after a failed identity check", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    f.setProfileUnavailable(true);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).ok).toBe(false);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revocations).toEqual(["fixture-refresh-1", "fixture-access-1"]);
  } finally { await f.close(); }
});
