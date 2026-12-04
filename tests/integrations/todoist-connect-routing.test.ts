import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const servicePath = "/todoist/oauth";
const callback = origin + prefix + servicePath + "/callback";
const issuer = "https://app.todoist.com";
const api = "https://api.todoist.com";
const tokenUrl = api + "/oauth/access_token";
const clientId = "fixture-todoist-client";
const clientSecret = "fixture-todoist-secret";
const projectId = "fixture-project";
const taskId = "fixture-task";
const projectPage = { results: [{ id: projectId, name: "Work" }], next_cursor: "another.project.page" };
const taskPage = { results: [{ id: taskId, project_id: projectId }], next_cursor: "another.task.page" };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_todoist", handle: "todoist-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "todoist-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_todoist", handle: "todoist-other", displayName: "Other",
    email: "other@example.test", containerId: "todoist-other" })).id;
  let actor = owner;
  let retired = false;
  let omitRefresh = false;
  let accessToken = "fixture-access";
  let refreshToken = "fixture-refresh";
  let scope: string | undefined = "data:read_write";
  let subject = "1234567";
  let refreshBarrier: Promise<void> | undefined;
  let statusOnRevoke = 200;
  let profileUnavailable = false;
  const operations: Array<{ method: string; url: string; body: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    const headers = new Headers(init?.headers);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");
    expect(url.origin).toBe(api);
    if (url.href === tokenUrl) {
      expect(init?.method).toBe("POST");
      expect(headers.get("content-type")).toContain("application/x-www-form-urlencoded");
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("client_id")).toBe(clientId);
      expect(body.get("client_secret")).toBe(clientSecret);
      if (body.get("grant_type") === "refresh_token") {
        expect(body.get("refresh_token")).toBe(refreshToken);
        await refreshBarrier;
        accessToken = "rotated-access";
        refreshToken = "rotated-refresh";
      } else {
        expect(body.get("grant_type")).toBe("authorization_code");
        expect(body.get("code")).toBe("fixture-code");
        expect(body.get("redirect_uri")).toBe(callback);
      }
      return Response.json({ access_token: accessToken, ...(!omitRefresh ? { refresh_token: refreshToken } : {}),
        token_type: "Bearer", expires_in: 3600, scope });
    }
    if (url.pathname === "/api/v1/revoke") {
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toBe("Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64"));
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("token")).toBe(accessToken);
      expect(body.get("token_type_hint")).toBe("access_token");
      return new Response(null, { status: statusOnRevoke });
    }
    expect(headers.get("authorization")).toBe(`Bearer ${accessToken}`);
    if (url.pathname === "/api/v1/user") return profileUnavailable ? new Response(null, { status: 503 })
      : Response.json({ id: subject, email: "owner@example.test", full_name: "Todoist Owner" });
    const method = init?.method ?? "GET";
    operations.push({ method, url: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.pathname.endsWith("/close")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/projects")) return Response.json(projectPage);
    if (url.pathname.endsWith("/tasks") && method === "GET") return Response.json(taskPage);
    return Response.json({ id: taskId, project_id: projectId });
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({
    db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    todoist: { clientId, clientSecret, redirectUri: callback, encryptionKey: Buffer.alloc(32, 36).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "todoist",
    isLegacyRetired: async (id, service) => id === owner && service === "todoist" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, provider, operations,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; },
    setScope: (value: string | undefined) => { scope = value; }, setSubject: (value: string) => { subject = value; },
    omitRefresh: () => { omitRefresh = true; }, holdRefresh: (barrier: Promise<void>) => { refreshBarrier = barrier; },
    setProfileUnavailable: (value: boolean) => { profileUnavailable = value; },
    setRevokeStatus: (value: number) => { statusOnRevoke = value; },
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "todoist", label: "Work" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "todoist", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe(issuer + "/oauth/authorize");
  expect(consent.searchParams.get("scope")).toBe("data:read_write");
  expect(consent.searchParams.get("redirect_uri")).toBe(callback);
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(servicePath + "/callback" + launch.search + "&code=fixture-code", { headers });
  expect((await finish()).status).toBe(403);
  expect((await finish({ cookie })).status).toBe(200);
  expect((await finish({ cookie })).status).not.toBe(200);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_todoist_"));
  expect(direct).toMatchObject({ service: "todoist", user_id: f.owner, account_label: "Work", account_email: "owner@example.test" });
  return direct!;
}

it("runs all six Todoist actions for the selected account and project through Matrix", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const call = (action: string, params = {}, route = "/read-call") => f.request(route, "POST", {
      service: "todoist", action, connectionId: direct.id, label: "Work", params,
    });
    const data = async (result: Response) => {
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    expect(await data(await call("list_projects", { limit: 12, cursor: "project.page" }))).toEqual(projectPage);
    const scoped = { service: "todoist", action: "list_tasks", label: "Work", galleryImport: true,
      accountBinding: { service: "todoist", connectionId: direct.id, accountLabel: "Work", expectedEmail: "owner@example.test" },
      params: { projectId, cursor: "task.page" } };
    expect(await data(await f.request("/read-call", "POST", scoped))).toEqual(taskPage);
    expect((await f.request("/read-call", "POST", { ...scoped, accountBinding: { ...scoped.accountBinding,
      expectedEmail: "someone-else@example.test" } })).status).toBe(403);
    expect(await data(await call("get_task", { taskId }))).toEqual({ id: taskId, project_id: projectId });
    expect((await call("get_task", { taskId: "../user" })).status).toBe(400);
    expect((await call("complete_task", { taskId })).status).toBe(403);
    expect((await call("list_tasks", { projectId: "../user" })).status).toBe(400);
    expect(await data(await call("create_task", { content: "Approved", description: "Details", priority: 3, dueDate: "2026-12-10", projectId }, "/call")))
      .toEqual({ id: taskId, project_id: projectId });
    expect(await data(await call("update_task", { taskId, description: "Updated" }, "/call"))).toEqual({ id: taskId, project_id: projectId });
    expect(await data(await call("complete_task", { taskId }, "/call"))).toEqual({ ok: true });
    expect(f.operations).toEqual([
      { method: "GET", url: "/api/v1/projects?limit=12&cursor=project.page", body: undefined },
      { method: "GET", url: "/api/v1/tasks?limit=25&cursor=task.page&project_id=fixture-project", body: undefined },
      { method: "GET", url: "/api/v1/tasks/" + taskId, body: undefined },
      { method: "POST", url: "/api/v1/tasks", body: { content: "Approved", description: "Details", priority: 3, due_date: "2026-12-10", project_id: projectId } },
      { method: "POST", url: "/api/v1/tasks/" + taskId, body: { description: "Updated" } },
      { method: "POST", url: "/api/v1/tasks/" + taskId + "/close", body: {} },
    ]);
    f.setActor(f.other);
    expect((await call("list_tasks")).ok).toBe(false);
    expect(f.operations).toHaveLength(6);
    f.setActor(f.owner);
    f.setRevokeStatus(503);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(502);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "todoist", direct.id)).not.toBeNull();
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(503);
    await f.db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = clock_timestamp() WHERE connection_id = $1", [direct.id]);
    f.setRevokeStatus(200);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "todoist", direct.id)).toBeNull();
  } finally { await f.close(); }
});

it("rotates the owner’s token, preserves scope, and retires only legacy Todoist use", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn(async () => ({ connectLinkUrl: "https://pipedream.com/fixture" }));
  const f = await fixture({ revokeAccount, createConnectToken, getOAuthUrl: () => "https://pipedream.com/fixture", getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "todoist", pipedreamAccountId: "fixture-legacy-todoist",
      accountLabel: "Work", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    let release!: () => void;
    f.holdRefresh(new Promise<void>(resolve => { release = resolve; }));
    f.setScope(undefined);
    const refresh = () => f.request(`/${direct.id}/refresh`, "POST");
    const first = refresh();
    try {
      await vi.waitFor(() => expect(f.provider.mock.calls.filter(([, init]) => String(init?.body).includes("grant_type=refresh_token"))).toHaveLength(1));
      expect((await refresh()).ok).toBe(false);
    } finally { release(); }
    expect((await first).status).toBe(200);
    f.retire();
    const call = { service: "todoist", action: "list_tasks", label: "Work" };
    expect((await f.request("/call", "POST", { ...call, connectionId: legacy.id })).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-todoist"], ["fixture-legacy-todoist"]]);
    expect((await f.request("/call", "POST", { ...call, connectionId: direct.id })).status).toBe(200);
    f.omitRefresh();
    expect((await refresh()).status).toBe(409);
    expect((await f.db.getConnectedService(direct.id))?.status).toBe("expired");
  } finally { await f.close(); }
});

it("enforces read-only grants and expires a grant that changes account on rotation", async () => {
  const f = await fixture();
  try {
    f.setScope("data:read");
    const direct = await connect(f);
    const call = (action: string, params: Record<string, unknown> = {}) => f.request("/call", "POST", {
      service: "todoist", action, connectionId: direct.id, params,
    });
    expect((await call("list_tasks")).status).toBe(200);
    expect((await call("complete_task", { taskId })).status).toBe(403);
    f.setSubject("8765432");
    expect((await f.request(`/${direct.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.db.getConnectedService(direct.id))?.status).toBe("expired");
    expect(f.operations).toHaveLength(1);
  } finally { await f.close(); }
});

it("revokes the latest Todoist grant when the refreshed profile is unavailable", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    f.setProfileUnavailable(true);
    expect((await f.request(`/${direct.id}/refresh`, "POST")).ok).toBe(false);
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
  } finally { await f.close(); }
});
