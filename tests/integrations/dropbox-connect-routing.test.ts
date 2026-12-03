import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const servicePath = "/dropbox/oauth";
const callback = origin + prefix + servicePath + "/callback";
const api = "https://api.dropboxapi.com";
const subject = "dbid:AAH4f99T0taONIb-OurWxbNQ6ywGRopQngc";
const scopes = ["account_info.read", "files.metadata.read", "files.content.write"];
const cursor = "fixture-dropbox-cursor +_/=";
const rootPage = { entries: [{ ".tag": "folder", name: "Exports", path_display: "/Exports" }], cursor, has_more: true };
const nextPage = { entries: [], cursor: "fixture-next-cursor", has_more: false };
const folder = { metadata: { name: "Quarterly", path_display: "/Exports/Quarterly" } };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_dropbox", handle: "dropbox-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "dropbox-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_dropbox", handle: "dropbox-other", displayName: "Other",
    email: "other@example.test", containerId: "dropbox-other" })).id;
  let actor = owner;
  let retired = false;
  let access = "fixture-access";
  let revoked = false;
  let account = subject;
  let reauthorizeForRevoke = false;
  let failRevoke = false;
  let challenge = "";
  const operations: Array<{ path: string; body: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    expect(url.origin).toBe(api);
    expect(init).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
    if (url.pathname === "/oauth2/token") {
      const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
      expect(body.client_id).toBe("fixture-dropbox-client");
      expect(body.client_secret).toBe("fixture-dropbox-secret");
      if (body.grant_type === "refresh_token") {
        expect(body).toMatchObject({ refresh_token: "fixture-refresh" });
        expect(body.redirect_uri).toBeUndefined();
        if (revoked) return Response.json({ error: "invalid_grant" }, { status: 400 });
        access = "refreshed-access";
        reauthorizeForRevoke = false;
        return Response.json({ access_token: access, expires_in: 14_400, token_type: "bearer" });
      }
      expect(body).toMatchObject({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: callback });
      expect(createHash("sha256").update(body.code_verifier!).digest("base64url")).toBe(challenge);
      return Response.json({ access_token: access, refresh_token: "fixture-refresh", expires_in: 14_400,
        token_type: "bearer", scope: scopes.join(" "), account_id: subject });
    }
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    if (url.pathname === "/2/users/get_current_account") {
      expect(init?.body).toBeUndefined();
      return Response.json({ account_id: account, disabled: false, email: "Owner@example.test",
        email_verified: true, name: { display_name: "Dropbox Owner" } });
    }
    if (url.pathname === "/2/auth/token/revoke") {
      expect(init?.body).toBeUndefined();
      if (failRevoke) {
        revoked = true;
        failRevoke = false;
        return new Response(null, { status: 503 });
      }
      if (reauthorizeForRevoke || revoked) return new Response(null, { status: 401 });
      revoked = true;
      return new Response(null, { status: 200 });
    }
    operations.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
    if (url.pathname === "/2/files/list_folder") return Response.json(rootPage);
    if (url.pathname === "/2/files/list_folder/continue") return Response.json(nextPage);
    expect(url.pathname).toBe("/2/files/create_folder_v2");
    return Response.json(folder);
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({
    db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    dropbox: { clientId: "fixture-dropbox-client", clientSecret: "fixture-dropbox-secret", redirectUri: callback,
      encryptionKey: Buffer.alloc(32, 43).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "dropbox",
    isLegacyRetired: async (id, service) => id === owner && service === "dropbox" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, provider, operations,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; },
    setAccount: (id: string) => { account = id; }, setChallenge: (value: string) => { challenge = value; },
    rejectCachedToken: () => { reauthorizeForRevoke = true; }, failRevoke: () => { failRevoke = true; },
    revoked: () => revoked,
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "dropbox", label: "Work" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "dropbox", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://www.dropbox.com/oauth2/authorize");
  expect(Object.fromEntries(consent.searchParams)).toMatchObject({ token_access_type: "offline",
    scope: scopes.join(" "), code_challenge_method: "S256", redirect_uri: callback });
  f.setChallenge(consent.searchParams.get("code_challenge")!);
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(servicePath + "/callback" + launch.search + "&code=fixture-code", { headers });
  expect((await finish()).status).toBe(403);
  expect((await finish({ cookie })).status).toBe(200);
  expect((await finish({ cookie })).ok).toBe(false);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_dropbox_"));
  expect(direct).toMatchObject({ service: "dropbox", user_id: f.owner, account_label: "Work", account_email: "owner@example.test" });
  return direct!;
}

it("keeps all Dropbox actions and exact account binding without Pipedream", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const callInput = { service: "dropbox", connectionId: direct.id, label: "Work" };
    const installedApp = { service: "dropbox", label: "Work", galleryImport: true,
      accountBinding: { service: "dropbox", connectionId: direct.id, accountLabel: "Work", expectedEmail: "owner@example.test" } };
    const data = async (result: Response) => {
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    expect(await data(await f.request("/read-call", "POST", { ...installedApp, action: "list_files" }))).toEqual(rootPage);
    expect(await data(await f.request("/read-call", "POST", { ...callInput, action: "list_files_continue", params: { cursor } })))
      .toEqual(nextPage);
    const write = { ...callInput, action: "create_folder", params: { path: "/Exports/Quarterly" } };
    expect((await f.request("/read-call", "POST", write)).status).toBe(403);
    expect((await f.request("/read-call", "POST", { ...installedApp, action: "list_files",
      accountBinding: { ...installedApp.accountBinding, expectedEmail: "someone-else@example.test" } })).status).toBe(403);
    expect((await f.request("/call", "POST", { ...write, params: { path: "/Exports/../Other" } })).ok).toBe(false);
    f.setActor(f.other);
    expect((await f.request("/read-call", "POST", { ...callInput, action: "list_files" })).ok).toBe(false);
    f.setActor(f.owner);
    expect(await data(await f.request("/call", "POST", write))).toEqual(folder);
    expect(f.operations).toEqual([
      { path: "/2/files/list_folder", body: { path: "", limit: 100 } },
      { path: "/2/files/list_folder/continue", body: { cursor } },
      { path: "/2/files/create_folder_v2", body: { path: "/Exports/Quarterly", autorename: false } },
    ]);
    const refresh = () => f.request(`/${direct.id}/refresh`, "POST");
    f.setAccount("dbid:cross-account");
    expect((await refresh()).status).toBe(409);
    f.setAccount(subject);
    expect((await refresh()).status).toBe(200);
    f.rejectCachedToken();
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revoked()).toBe(true);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "dropbox", direct.id)).toBeNull();
  } finally { await f.close(); }
});

it("blocks retired Pipedream Dropbox use while preserving explicit retryable cleanup", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn();
  const f = await fixture({ revokeAccount, createConnectToken, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "dropbox", pipedreamAccountId: "fixture-legacy-dropbox",
      accountLabel: "Work", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    expect((await f.request("/call", "POST", { service: "dropbox", action: "list_files", label: "Work", connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-dropbox"], ["fixture-legacy-dropbox"]]);
    f.failRevoke();
    expect((await f.request(`/${direct.id}`, "DELETE")).ok).toBe(false);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "dropbox", direct.id)).toMatchObject({ revoking: true });
    expect((await f.request("/read-call", "POST", { service: "dropbox", action: "list_files", connectionId: direct.id })).ok).toBe(false);
    // The provider revoked the grant before the failed response. Retry after the cleanup lease expires.
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "dropbox", direct.id)).toBeNull();
  } finally { await f.close(); }
});
