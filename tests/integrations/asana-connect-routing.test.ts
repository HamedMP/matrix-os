import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const servicePath = "/asana/oauth";
const callback = origin + prefix + servicePath + "/callback";
const clientId = "103465789";
const clientSecret = "fixture-asana-secret";
const scope = "workspaces:read projects:read tasks:read tasks:write";
const user = { gid: "50001", name: "Test User", email: "as-owner@example.test" };
const workspaces = { data: [{ gid: "101", name: "A" }, { gid: "202", name: "B" }], next_page: null };
const projects = { data: [{ gid: "303", name: "Backlog" }], next_page: { offset: "opaque=+slash/" } };
const tasks = { data: [{ gid: "404", name: "Check" }], next_page: null };
const created = { data: { gid: "405", name: "New" } };
const updated = { data: { gid: "405", completed: true } };

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "owner_asana", handle: "asana-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "asana-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_asana", handle: "asana-other", displayName: "Other",
    email: "other@example.test", containerId: "asana-other" })).id;
  let actor = owner;
  let legacyRetired = false;
  let tokenClient = clientId;
  let access = "asana-access";
  let refresh = "asana-refresh";
  let challenge = "";
  const provider = vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    expect(target.origin).toBe("https://app.asana.com");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    if (target.pathname.startsWith("/-/")) {
      expect(init?.method).toBe("POST");
      expect(headers.get("content-type")).toBe("application/x-www-form-urlencoded");
      const form = init?.body as URLSearchParams;
      switch (target.pathname) {
        case "/-/oauth_token": {
          expect(form.get("client_id")).toBe(clientId);
          expect(form.get("client_secret")).toBe(clientSecret);
          if (form.get("grant_type") === "authorization_code") {
            expect(form.get("redirect_uri")).toBe(callback);
            expect(form.get("code")).toBe("provider-code");
            expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(challenge);
          } else {
            expect(form.get("grant_type")).toBe("refresh_token");
            expect(form.get("refresh_token")).toBe(refresh);
            access = "asana-access-2";
            refresh = "asana-refresh-2";
          }
          return Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600, token_type: "bearer", data: user });
        }
        case "/-/token_info":
          expect(form.get("token")).toBe(access);
          return Response.json({ client_id: tokenClient, scope, active: true, token_type: "bearer" });
        case "/-/oauth_revoke":
          expect(form.get("token")).toBe(refresh);
          expect(form.get("client_id")).toBe(clientId);
          expect(form.get("client_secret")).toBe(clientSecret);
          return new Response(null, { status: 200 });
        default:
          throw new Error("Unexpected OAuth endpoint");
      }
    }
    expect(headers.get("authorization")).toBe("Bearer " + access);
    const match = init?.method + " " + target.pathname;
    switch (match) {
      case "GET /api/1.0/workspaces":
        expect(target.searchParams.get("limit")).toBe("25");
        return Response.json(workspaces);
      case "GET /api/1.0/workspaces/202/projects":
        expect(target.searchParams.get("limit")).toBe("11");
        return Response.json(projects);
      case "GET /api/1.0/projects/303/tasks":
        expect(target.searchParams.get("limit")).toBe("4");
        expect(target.searchParams.get("offset")).toBe("opaque=+slash/");
        return Response.json(tasks);
      case "POST /api/1.0/tasks":
        expect(JSON.parse(String(init?.body))).toEqual({ data: { workspace: "202", projects: ["303"], name: "New" } });
        return Response.json(created, { status: 201 });
      case "PUT /api/1.0/tasks/405":
        expect(JSON.parse(String(init?.body))).toEqual({ data: { due_on: null, completed: true } });
        return Response.json(updated);
      default:
        throw new Error("Unexpected fixture endpoint: " + match);
    }
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({
    db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + "/api/integrations/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    asana: { clientId, clientSecret, redirectUri: callback, encryptionKey: Buffer.alloc(32, 33).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "asana",
    isLegacyRetired: async (id, service) => id === owner && service === "asana" && legacyRetired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { app, request, provider, owner, other, db,
    setActor: (id: string) => { actor = id; }, retire: () => { legacyRetired = true; },
    setChallenge: (value: string) => { challenge = value; }, setTokenClient: (value: string) => { tokenClient = value; },
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function start(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "asana", label: "Work", redirectUri: "matrixos://integrations" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "asana", origin)).toBe(true);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "linear", origin)).toBe(false);
  expect(launch.pathname).toBe(prefix + servicePath + "/authorize");
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe("https://app.asana.com/-/oauth_authorize");
  expect(consent.searchParams.get("scope")).toBe(scope);
  expect(consent.searchParams.get("state")).toBe(launch.searchParams.get("state"));
  expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
  f.setChallenge(consent.searchParams.get("code_challenge")!);
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = servicePath + "/callback" + launch.search + "&code=provider-code";
  expect((await f.app.request(finish)).status).toBe(403);
  return { finish, cookie };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const { finish, cookie } = await start(f);
  const result = await f.app.request(finish, { headers: { cookie } });
  expect(result.status).toBe(302);
  expect(result.headers.get("location")).toBe("matrixos://integrations");
  expect((await f.app.request(finish, { headers: { cookie } })).status).toBe(400);
  const row = (await f.db.listConnectedServices(f.owner)).find(account => account.pipedream_account_id.startsWith("matrix_asana_"))!;
  expect(row).toMatchObject({ account_label: "Work", account_email: user.email, service: "asana", scopes: scope.split(" ") });
  return row;
}

describe("Matrix Asana Connect Apps", () => {
  it("uses the bound owner's grant for all five actions and keeps exact workspace and pagination requests", async () => {
    const f = await fixture();
    try {
      const row = await connect(f);
      expect((await f.db.getUserById(f.owner))?.pipedream_external_id).toBeNull();
      const action = { service: "asana", action: "list_workspaces", label: "Work", connectionId: row.id };
      const gallery = { ...action, galleryImport: true, accountBinding: { service: "asana", connectionId: row.id,
        accountLabel: "Work", expectedEmail: user.email } };
      f.setActor(f.other);
      expect((await f.request("/read-call", "POST", gallery)).ok).toBe(false);
      f.setActor(f.owner);
      expect((await f.request("/read-call", "POST", { ...gallery, action: "create_task",
        params: { workspaceId: "202", name: "New" } })).status).toBe(403);
      expect(await (await f.request("/read-call", "POST", gallery)).json()).toMatchObject({ data: workspaces });

      const cases = [
        ["list_projects", { workspaceId: "202", limit: 11 }, projects],
        ["list_tasks", { projectId: "303", limit: 4, cursor: "opaque=+slash/" }, tasks],
        ["create_task", { workspaceId: "202", projectIds: ["303"], name: "New" }, created],
        ["update_task", { taskId: "405", dueOn: null, completed: true }, updated],
      ] as const;
      for (const [actionId, params, expected] of cases) {
        const response = await f.request("/call", "POST", { ...action, action: actionId, params });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ data: expected });
      }
      expect((await f.request("/" + row.id + "/refresh", "POST")).status).toBe(200);
      expect(await (await f.request("/read-call", "POST", gallery)).json()).toMatchObject({ data: workspaces });
      expect((await f.request("/" + row.id, "DELETE")).status).toBe(200);
      expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
    } finally { await f.close(); }
  });

  it("refuses a credential with a different app audience", async () => {
    const f = await fixture();
    try {
      const { finish, cookie } = await start(f);
      f.setTokenClient("123-other-app");
      expect((await f.app.request(finish, { headers: { cookie } })).status).toBe(502);
      expect(await f.db.listConnectedServices(f.owner)).toEqual([]);
    } finally { await f.close(); }
  });

  it("stops legacy execution and retains retryable explicit revocation during retirement", async () => {
    const proxyGet = vi.fn(async () => workspaces);
    const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("fixture unavailable")).mockResolvedValueOnce(undefined);
    const f = await fixture({ proxyGet, revokeAccount, createConnectToken: vi.fn(async () => ({ connectLinkUrl: "https://pipedream.com/legacy-consent" })), getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
    try {
      await f.db.updatePipedreamExternalId(f.owner, "pipedream-asana-fixture-owner");
      const legacy = await f.db.connectService({ userId: f.owner, service: "asana", pipedreamAccountId: "legacy-asana",
        accountLabel: "Work", scopes: [] });
      const direct = await connect(f);
      const call = (connectionId: string) => f.request("/call", "POST",
        { service: "asana", action: "list_workspaces", connectionId, label: "Work" });
      expect((await call(legacy.id)).status).toBe(200);
      f.retire();
      expect((await call(legacy.id)).status).toBe(409);
      expect((await f.request("/" + legacy.id + "/refresh", "POST")).status).toBe(409);
      expect(await (await call(direct.id)).json()).toMatchObject({ data: workspaces });
      expect((await f.request("/" + legacy.id, "DELETE")).status).toBe(502);
      expect((await f.request("/" + legacy.id, "DELETE")).status).toBe(200);
      expect(revokeAccount.mock.calls).toEqual([["legacy-asana"], ["legacy-asana"]]);
      expect(proxyGet).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });
});
