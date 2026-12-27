import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl, nativeMobileTargetPolicy } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const servicePath = "/clickup/oauth";
const callback = origin + prefix + servicePath + "/callback";
const providerOrigin = "https://api.clickup.com";
const accessToken = "fixture-clickup-access";
const clientId = "fixture-clickup-client";
const clientSecret = "fixture-clickup-secret";
const email = "owner@example.test";
const task = { id: "tsk_1", name: "Release checklist", custom_fields: [{ id: "field", value: 3 }] };
const teams = { teams: [{ id: "12", name: "Personal" }, { id: "22", name: "Project" }] };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_clickup", handle: "clickup-owner", displayName: "Owner",
    email, containerId: "clickup-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_clickup", handle: "clickup-other", displayName: "Other",
    email: "other@example.test", containerId: "clickup-other" })).id;
  let actor = owner;
  let retired = false;
  let providerUser = 471;
  let revoked = false;
  const operations: Array<{ method: string; path: string; body: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    expect(url.origin).toBe(providerOrigin);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");
    if (url.pathname === "/api/v2/oauth/token") {
      expect(url.search).toBe("");
      expect(init?.method).toBe("POST");
      expect(new Headers(init.headers).get("content-type")).toBe("application/json");
      expect(JSON.parse(String(init.body))).toEqual({ client_id: clientId, client_secret: clientSecret, code: "fixture-code" });
      return Response.json({ access_token: accessToken });
    }
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${accessToken}`);
    if (revoked) return Response.json({ err: "Token not found", ECODE: "OAUTH_025" }, { status: 400 });
    if (url.pathname === "/api/v2/user") {
      return Response.json({ user: { id: providerUser, email, username: "ClickUp Owner" } });
    }
    const method = init?.method ?? "GET";
    operations.push({ method, path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.pathname === "/api/v2/team") return Response.json(teams);
    if (url.pathname === "/api/v2/task/other") {
      return Response.json({ err: "Team not authorized", ECODE: "OAUTH_023" }, { status: 403 });
    }
    return Response.json(task);
  });
  vi.stubGlobal("fetch", provider);
  // An installed existing provider keeps the baseline bootable so ClickUp must
  // fail on the actual owner route before the replacement is added.
  const configured = await createConfiguredGoogleWorkspace({
    db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    clickup: { clientId, clientSecret, redirectUri: callback, encryptionKey: Buffer.alloc(32, 97).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "clickup",
    isLegacyRetired: async (id, service) => id === owner && service === "clickup" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, provider, operations, setActor: (id: string) => { actor = id; },
    retire: () => { retired = true; }, revokeClickUp: () => { revoked = true; },
    setProviderUser: (id: number) => { providerUser = id; }, close: configured.close };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>, redirectUri?: string) {
  const started = await f.request("/connect", "POST", { service: "clickup", label: "Work", redirectUri });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "clickup", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://app.clickup.com/api");
  expect(Object.fromEntries(consent.searchParams)).toEqual({ client_id: clientId, redirect_uri: callback, state: launch.searchParams.get("state") });
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(servicePath + "/callback" + launch.search + "&code=fixture-code", { headers });
  expect((await finish()).status).toBe(403);
  const completed = await finish({ cookie });
  expect(completed.status).toBe(redirectUri ? 302 : 200);
  if (redirectUri) expect(completed.headers.get("location")).toBe(redirectUri);
  expect((await finish({ cookie })).ok).toBe(false);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_clickup_"));
  expect(direct).toMatchObject({ service: "clickup", user_id: f.owner, account_label: "Work", account_email: email });
  return direct!;
}

it("preserves all four ClickUp REST actions and installed-app read authority without Pipedream", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const call = (action: string, params = {}, route = "/read-call") => f.request(route, "POST", {
      service: "clickup", action, connectionId: direct.id, label: "Work", params,
    });
    const data = async (result: Response) => {
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    expect(await data(await call("list_workspaces"))).toEqual(teams);
    const galleryRead = { service: "clickup", action: "get_task", label: "Work", galleryImport: true,
      accountBinding: { service: "clickup", connectionId: direct.id, accountLabel: "Work", expectedEmail: email },
      params: { taskId: task.id } };
    expect(await data(await f.request("/read-call", "POST", galleryRead))).toEqual(task);
    expect((await f.request("/read-call", "POST", { ...galleryRead, accountBinding: { ...galleryRead.accountBinding,
      expectedEmail: "someone-else@example.test" } })).status).toBe(403);
    const create = { listId: "22", name: "Release checklist", description: "Owner approved", priority: 2, dueDate: 1796236800000 };
    expect((await call("create_task", create)).status).toBe(403);
    expect(await data(await call("create_task", create, "/call"))).toEqual(task);
    expect(await data(await call("update_task", { taskId: task.id, status: "done" }, "/call"))).toEqual(task);
    expect((await call("get_task", { taskId: "other" })).status).toBe(403);
    expect((await call("get_task", { taskId: ".." })).status).toBe(400);
    f.setActor(f.other);
    expect((await call("list_workspaces")).ok).toBe(false);
    expect(f.operations).toEqual([
      { method: "GET", path: "/api/v2/team", body: undefined },
      { method: "GET", path: "/api/v2/task/tsk_1", body: undefined },
      { method: "POST", path: "/api/v2/list/22/task", body: { name: create.name, description: create.description,
        priority: create.priority, due_date: create.dueDate, check_required_custom_fields: true } },
      { method: "PUT", path: "/api/v2/task/tsk_1", body: { status: "done" } },
      { method: "GET", path: "/api/v2/task/other", body: undefined },
    ]);
    f.setActor(f.owner);
    const before = f.provider.mock.calls.length;
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "clickup", direct.id)).toBeNull();
    expect((await call("list_workspaces")).ok).toBe(false);
    expect(f.provider).toHaveBeenCalledTimes(before);
  } finally { await f.close(); }
});

it("returns to the native Settings flow and protects the existing ClickUp identity on refresh", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f, nativeMobileTargetPolicy().integrationRedirectUri);
    const refresh = () => f.request(`/${direct.id}/refresh`, "POST");
    expect((await refresh()).status).toBe(200);
    expect(f.provider.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/api/v2/oauth/token", "/api/v2/user", "/api/v2/user",
    ]);
    f.setProviderUser(900);
    expect((await refresh()).status).toBe(409);
    expect((await f.db.getConnectedService(direct.id))?.status).toBe("expired");
  } finally { await f.close(); }
});

it("keeps explicit legacy cleanup after ClickUp retirement and expires a revoked direct grant", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn(async () => ({ connectLinkUrl: "https://pipedream.com/fixture" }));
  const f = await fixture({ revokeAccount, createConnectToken, getOAuthUrl: vi.fn(() => "https://pipedream.com/fixture"), getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "clickup", pipedreamAccountId: "fixture-legacy-clickup",
      accountLabel: "Work", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    f.retire();
    const call = (connectionId: string) => f.request("/call", "POST", {
      service: "clickup", action: "list_workspaces", label: "Work", connectionId,
    });
    expect((await call(legacy.id)).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-clickup"], ["fixture-legacy-clickup"]]);
    f.revokeClickUp();
    expect((await call(direct.id)).status).toBe(409);
    expect((await f.db.getConnectedService(direct.id))?.status).toBe("expired");
  } finally { await f.close(); }
});
