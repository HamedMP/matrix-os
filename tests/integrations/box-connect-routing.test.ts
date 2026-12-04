import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const servicePath = "/box/oauth";
const callback = origin + prefix + servicePath + "/callback";
const api = "https://api.box.com";
const marker = "box-fixture +/=";
const rootPage = { entries: [{ type: "folder", id: "5", name: "Exports", etag: "0" }], next_marker: marker, limit: 25 };
const markerPage = { entries: [], next_marker: null, limit: 2 };
const offsetPage = { entries: [], offset: 50, total_count: 50, limit: 25 };
const file = { type: "file", id: "23", name: "Report", description: "" };
const folder = { type: "folder", id: "67", name: "Quarterly", parent: { id: "5" } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_box", handle: "box-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "box-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_box", handle: "box-other", displayName: "Other",
    email: "other@example.test", containerId: "box-other" })).id;
  let actor = owner;
  let retired = false;
  let enterprise = "158";
  let tokenVersion = 0;
  let accessExpiresAt = 0;
  let revokeFailure = false;
  let profileUnavailable = false;
  let revoked = false;
  const revocations: string[] = [];
  const operations: Array<{ path: string; query: Record<string, string>; body: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    expect(url.origin).toBe(api);
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    if (url.pathname.startsWith("/oauth2/")) {
      expect(init?.method).toBe("POST");
      const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
      expect(body.client_id).toBe("fixture-box-client");
      expect(body.client_secret).toBe("fixture-box-secret");
      if (url.pathname === "/oauth2/revoke") {
        revocations.push(body.token!);
        if (body.token !== `fixture-refresh-${tokenVersion}`) return Response.json({ error: "invalid_grant" }, { status: 400 });
        if (revokeFailure) {
          revokeFailure = false;
          return new Response(null, { status: 503 });
        }
        revoked = true;
        return new Response(null, { status: 200 });
      }
      expect(url.pathname).toBe("/oauth2/token");
      if (body.grant_type === "refresh_token") {
        if (body.refresh_token !== `fixture-refresh-${tokenVersion}`) return Response.json({ error: "invalid_grant" }, { status: 400 });
        tokenVersion++;
      } else {
        expect(body).toMatchObject({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: callback });
        expect(body.code_verifier).toBeUndefined();
      }
      accessExpiresAt = Date.now() + 3_600_000;
      return Response.json({ access_token: `fixture-access-${tokenVersion}`, refresh_token: `fixture-refresh-${tokenVersion}`,
        expires_in: 3600, token_type: "bearer", restricted_to: [] });
    }
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer fixture-access-${tokenVersion}`);
    expect(new Headers(init?.headers).has("as-user")).toBe(false);
    if (url.pathname === "/2.0/users/me") {
      expect(init?.method).toBe("GET");
      expect(url.searchParams.get("fields")).toBe("id,login,name,enterprise");
      if (Date.now() >= accessExpiresAt) return new Response(null, { status: 401 });
      if (profileUnavailable) return new Response(null, { status: 503 });
      return Response.json({ id: "162", login: "Owner@example.test", name: "Box Owner", enterprise: { id: enterprise } });
    }
    const query = Object.fromEntries(url.searchParams);
    operations.push({ path: url.pathname, query, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.pathname === "/2.0/folders/0/items") {
      expect(init?.method).toBe("GET");
      return Response.json(query.marker ? markerPage : query.offset ? offsetPage : rootPage);
    }
    if (url.pathname === "/2.0/files/23") {
      expect(init?.method).toBe("GET");
      return Response.json(file);
    }
    expect(url.pathname).toBe("/2.0/folders");
    expect(init?.method).toBe("POST");
    return Response.json(folder, { status: 201 });
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({
    db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    box: { clientId: "fixture-box-client", clientSecret: "fixture-box-secret", redirectUri: callback,
      encryptionKey: Buffer.alloc(32, 44).toString("base64url") },
    isEnabled: async (id, service) => id === owner && String(service) === "box",
    isLegacyRetired: async (id, service) => id === owner && String(service) === "box" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, operations, revocations,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; },
    setEnterprise: (id: string) => { enterprise = id; },
    setProfileUnavailable: (value: boolean) => { profileUnavailable = value; },
    failRevoke: () => { revokeFailure = true; }, revoked: () => revoked,
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "box", label: "Work" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "box", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://account.box.com/api/oauth2/authorize");
  expect(Object.fromEntries(consent.searchParams)).toMatchObject({ client_id: "fixture-box-client",
    response_type: "code", scope: "root_readwrite", redirect_uri: callback });
  expect(consent.searchParams.has("code_challenge")).toBe(false);
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(servicePath + "/callback" + launch.search + "&code=fixture-code", { headers });
  expect((await finish()).status).toBe(403);
  expect((await finish({ cookie })).status).toBe(200);
  expect((await finish({ cookie })).ok).toBe(false);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_box_"));
  expect(direct).toMatchObject({ service: "box", user_id: f.owner, account_label: "Work", account_email: "owner@example.test" });
  return direct!;
}

it("keeps all Box actions, exact account selection and raw metadata through Matrix OAuth", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const callInput = { service: "box", connectionId: direct.id, label: "Work" };
    const installedApp = { service: "box", label: "Work", galleryImport: true,
      accountBinding: { service: "box", connectionId: direct.id, accountLabel: "Work", expectedEmail: "owner@example.test" } };
    const data = async (result: Response) => {
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    expect(await data(await f.request("/read-call", "POST", { ...installedApp, action: "list_files" }))).toEqual(rootPage);
    const read = { ...callInput, action: "list_files" };
    expect(await data(await f.request("/read-call", "POST", { ...read, params: { cursor: marker, limit: 2 } }))).toEqual(markerPage);
    expect(await data(await f.request("/read-call", "POST", { ...read, params: { offset: 50 } }))).toEqual(offsetPage);
    expect((await f.request("/read-call", "POST", { ...read, params: { cursor: marker, offset: 50 } })).ok).toBe(false);
    expect(await data(await f.request("/read-call", "POST", { ...installedApp, action: "get_file",
      params: { fileId: "23", fields: "name,description" } }))).toEqual(file);
    const write = { ...callInput, action: "create_folder", params: { parentFolderId: "5", name: "Quarterly" } };
    expect((await f.request("/read-call", "POST", write)).status).toBe(403);
    expect((await f.request("/read-call", "POST", { ...installedApp, action: "list_files",
      accountBinding: { ...installedApp.accountBinding, expectedEmail: "somebody-else@example.test" } })).status).toBe(403);
    f.setActor(f.other);
    expect((await f.request("/read-call", "POST", read)).ok).toBe(false);
    f.setActor(f.owner);
    expect(await data(await f.request("/call", "POST", write))).toEqual(folder);
    expect(f.operations).toEqual([
      { path: "/2.0/folders/0/items", query: { usemarker: "true", limit: "25" }, body: undefined },
      { path: "/2.0/folders/0/items", query: { usemarker: "true", limit: "2", marker }, body: undefined },
      { path: "/2.0/folders/0/items", query: { usemarker: "false", limit: "25", offset: "50" }, body: undefined },
      { path: "/2.0/files/23", query: { fields: "name,description" }, body: undefined },
      { path: "/2.0/folders", query: {}, body: { name: "Quarterly", parent: { id: "5" } } },
    ]);
    const refresh = () => f.request(`/${direct.id}/refresh`, "POST");
    expect((await refresh()).status).toBe(200);
    expect((await refresh()).status).toBe(200);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revocations).toEqual(["fixture-refresh-2"]);
    expect(f.revoked()).toBe(true);
  } finally { await f.close(); }
});

it("refuses a rotated Box token bound to another enterprise", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    f.setEnterprise("423");
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request("/read-call", "POST", { service: "box", action: "list_files", connectionId: direct.id })).ok).toBe(false);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "box", direct.id)).toMatchObject({ status: "expired" });
    expect(f.operations).toEqual([]);
  } finally { await f.close(); }
});

it("retires Box Pipedream calls and retries explicit disconnects", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn();
  const f = await fixture({ revokeAccount, createConnectToken, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "box", pipedreamAccountId: "fixture-legacy-box",
      accountLabel: "Work", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    expect((await f.request("/call", "POST", { service: "box", action: "list_files", label: "Work", connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-box"], ["fixture-legacy-box"]]);
    f.failRevoke();
    expect((await f.request(`/${direct.id}`, "DELETE")).ok).toBe(false);
    expect((await f.request("/read-call", "POST", { service: "box", action: "list_files", connectionId: direct.id })).ok).toBe(false);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() WHERE connection_id = $1", [direct.id]);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revocations).toEqual(["fixture-refresh-0", "fixture-refresh-0"]);
  } finally { await f.close(); }
});

it.each([
  { name: "before access expiry", waitMs: 0, revokedToken: "fixture-refresh-1" },
  { name: "after access expiry", waitMs: 3_600_001, revokedToken: "fixture-refresh-2" },
])("recovers pending Box identity verification $name", async ({ waitMs, revokedToken }) => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const f = await fixture();
  try {
    const direct = await connect(f);
    f.setProfileUnavailable(true);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).ok).toBe(false);
    const read = () => f.request("/read-call", "POST", { service: "box", action: "list_files", connectionId: direct.id, label: "Work" });
    expect((await read()).ok).toBe(false);
    expect(f.operations).toEqual([]);

    f.setProfileUnavailable(false);
    now += waitMs;
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(200);
    const result = await read();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ data: rootPage });
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revocations).toEqual([revokedToken]);
  } finally { await f.close(); }
});

it("disconnects a rotated Box grant while identity checking is unavailable", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    f.setProfileUnavailable(true);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).ok).toBe(false);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(f.revocations).toEqual(["fixture-refresh-1"]);
    expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
  } finally { await f.close(); }
});
