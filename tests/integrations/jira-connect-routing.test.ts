import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const servicePath = "/jira/oauth";
const callback = origin + prefix + servicePath + "/callback";
const issuer = "https://auth.atlassian.com";
const api = "https://api.atlassian.com";
const resourcesPath = "/oauth/token/accessible-resources";
const siteA = "8594f221-9797-5f78-1fa4-485e198d7cd0";
const siteB = "1324a887-45db-1bf4-1e99-ef0ff456d421";
const otherSite = "11223344-a1b2-3b33-c444-def123456789";
const scopes = ["read:me", "read:jira-work", "write:jira-work"];
const fields = "summary,status,issuetype,project,description,updated";
const adf = { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Approved" }] }] };
const sites = [
  { id: siteA, url: "https://team-a.atlassian.net", name: "Team A", scopes: ["read:jira-work", "write:jira-work"] },
  { id: siteB, url: "https://team-b.atlassian.net", name: "Team B", scopes: ["read:jira-work"] },
];

afterEach(() => vi.unstubAllGlobals());

async function fixture(pipedream?: PipedreamConnectClient) {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_jira", handle: "jira-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "jira-owner" })).id;
  const other = (await db.createUser({ clerkId: "other_jira", handle: "jira-other", displayName: "Other",
    email: "other@example.test", containerId: "jira-other" })).id;
  let actor = owner;
  let retired = false;
  let providerSites = sites;
  let issuerToken = "fixture-access";
  let issuerRefresh = "fixture-refresh";
  let revoked = false;
  let completeRefresh: Promise<void> | undefined;
  const operations: Array<{ method: string; url: string; body: unknown }> = [];
  const provider = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(String(target));
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");
    if (url.href === issuer + "/oauth/token") {
      const body = JSON.parse(String(init?.body));
      expect(init?.method).toBe("POST");
      expect(body.client_id).toBe("fixture-jira-client");
      expect(body.client_secret).toBe("fixture-jira-secret");
      if (body.grant_type === "refresh_token") {
        expect(body.refresh_token).toBe(issuerRefresh);
        await completeRefresh;
        if (revoked) return Response.json({ error: "invalid_grant" }, { status: 403 });
        issuerRefresh = "rotated-refresh";
        issuerToken = "rotated-access";
      } else {
        expect(body).toMatchObject({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: callback });
      }
      return Response.json({ access_token: issuerToken, refresh_token: issuerRefresh, expires_in: 3600, scope: scopes.join(" ") });
    }
    expect(url.origin).toBe(api);
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${issuerToken}`);
    if (url.pathname === "/me") {
      return Response.json({ account_type: "atlassian", account_id: "712020:owner-171", account_status: "active",
        email: "owner@example.test", name: "Jira Owner" });
    }
    if (url.pathname === resourcesPath) return Response.json(providerSites);
    const method = init?.method ?? "GET";
    operations.push({ method, url: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "PUT") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/search/jql")) return Response.json({ issues: [{ key: "TEAM-1" }], nextPageToken: "page-two", isLast: false });
    if (url.pathname.endsWith("/project/search")) return Response.json({ startAt: 8, values: [{ key: "TEAM" }], isLast: false });
    return Response.json({ id: "10000", key: "TEAM-1" }, { status: method === "POST" ? 201 : 200 });
  });
  vi.stubGlobal("fetch", provider);
  const configured = await createConfiguredGoogleWorkspace({
    db,
    googleDrive: { clientId: "123-drive.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 24).toString("base64url") },
    jira: { clientId: "fixture-jira-client", clientSecret: "fixture-jira-secret", redirectUri: callback,
      encryptionKey: Buffer.alloc(32, 35).toString("base64url") },
    isEnabled: async (id, service) => id === owner && service === "jira",
    isLegacyRetired: async (id, service) => id === owner && service === "jira" && retired,
    admit: async (_id, work) => work(),
  });
  const app = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor,
    googleWorkspace: configured.runtime, pipedream });
  const request = (path: string, method: string, body?: unknown) => app.request(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { db, owner, other, app, request, provider, operations, runtime: configured.runtime,
    setActor: (id: string) => { actor = id; }, retire: () => { retired = true; }, revokeAtlassian: () => { revoked = true; },
    setSites: (value: typeof sites) => { providerSites = value; }, holdRefresh: (barrier: Promise<void>) => { completeRefresh = barrier; },
    close: async () => { await configured.close(); await db.destroy(); } };
}

async function connect(f: Awaited<ReturnType<typeof fixture>>) {
  const started = await f.request("/connect", "POST", { service: "jira", label: "Work" });
  expect(started.status).toBe(200);
  const launch = new URL((await started.json()).url);
  expect(isMatrixOAuthAuthorizeUrl(launch.href, "jira", origin)).toBe(true);
  const authorize = launch.pathname.slice(prefix.length) + launch.search;
  f.setActor(f.other);
  expect((await f.app.request(authorize)).status).toBe(403);
  f.setActor(f.owner);
  const browser = await f.app.request(authorize);
  expect(browser.status).toBe(302);
  const consent = new URL(browser.headers.get("location")!);
  expect(consent.origin + consent.pathname).toBe(issuer + "/authorize");
  expect(consent.searchParams.get("audience")).toBe("api.atlassian.com");
  expect(consent.searchParams.get("scope")?.split(" ")).toEqual([...scopes, "offline_access"]);
  const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
  const finish = (headers?: HeadersInit) => f.app.request(servicePath + "/callback" + launch.search + "&code=fixture-code", { headers });
  expect((await finish()).status).toBe(403);
  expect((await finish({ cookie })).status).toBe(200);
  expect((await finish({ cookie })).status).not.toBe(200);
  const [direct] = (await f.db.listConnectedServices(f.owner)).filter(row => row.pipedream_account_id.startsWith("matrix_jira_"));
  expect(direct).toMatchObject({ service: "jira", user_id: f.owner, account_label: "Work", account_email: "owner@example.test" });
  return direct!;
}

it("keeps all seven Jira actions, explicit tenant selection, and installed app read authority without Pipedream", async () => {
  const f = await fixture();
  try {
    const direct = await connect(f);
    const call = (action: string, params = {}, route = "/read-call") => f.request(route, "POST", {
      service: "jira", action, connectionId: direct.id, label: "Work", params,
    });
    const data = async (result: Response) => {
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    expect(await data(await call("list_sites"))).toEqual(sites);
    const projectRead = { service: "jira", action: "list_projects", label: "Work", galleryImport: true,
      accountBinding: { service: "jira", connectionId: direct.id, accountLabel: "Work", expectedEmail: "owner@example.test" },
      params: { cloudId: siteB, maxResults: 12, startAt: 8 } };
    expect(await data(await f.request("/read-call", "POST", projectRead))).toEqual({ startAt: 8, values: [{ key: "TEAM" }], isLast: false });
    expect((await f.request("/read-call", "POST", { ...projectRead, accountBinding: { ...projectRead.accountBinding,
      expectedEmail: "someone-else@example.test" } })).status).toBe(403);
    expect(await data(await call("search_issues", { cloudId: siteA, jql: "project = TEAM", maxResults: 3, nextPageToken: "page-one" })))
      .toEqual({ issues: [{ key: "TEAM-1" }], nextPageToken: "page-two", isLast: false });
    expect(await data(await call("get_issue", { cloudId: siteA, issueKey: "TEAM-1" }))).toEqual({ id: "10000", key: "TEAM-1" });
    const add = { cloudId: siteA, issueKey: "TEAM-1", body: adf };
    expect((await call("add_comment", add)).status).toBe(403);
    expect((await call("add_comment", { ...add, cloudId: siteB }, "/call")).status).toBe(403);
    expect((await call("get_issue", { cloudId: otherSite, issueKey: "TEAM-1" })).status).toBe(403);
    expect(f.operations).toHaveLength(3);
    const creation = { cloudId: siteA, projectKey: "TEAM", issueType: "Task", summary: "A", description: adf };
    expect(await data(await call("create_issue", creation, "/call"))).toEqual({ id: "10000", key: "TEAM-1" });
    expect(await data(await call("update_issue", { cloudId: siteA, issueKey: "TEAM-1", fields: { summary: "B", labels: ["infra"] } }, "/call"))).toEqual({ ok: true });
    expect(await data(await call("add_comment", add, "/call"))).toEqual({ id: "10000", key: "TEAM-1" });
    const jira = `/ex/jira/${siteA}/rest/api/3`;
    const fieldQuery = new URLSearchParams({ fields });
    expect(f.operations).toEqual([
      { method: "GET", url: `/ex/jira/${siteB}/rest/api/3/project/search?maxResults=12&startAt=8`, body: undefined },
      { method: "GET", url: jira + "/search/jql?" + new URLSearchParams({ jql: "project = TEAM", maxResults: "3", fields, nextPageToken: "page-one" }), body: undefined },
      { method: "GET", url: jira + "/issue/TEAM-1?" + fieldQuery, body: undefined },
      { method: "POST", url: jira + "/issue", body: { fields: { project: { key: "TEAM" }, issuetype: { name: "Task" }, summary: "A", description: adf } } },
      { method: "PUT", url: jira + "/issue/TEAM-1", body: { fields: { summary: "B", labels: ["infra"] } } },
      { method: "POST", url: jira + "/issue/TEAM-1/comment", body: { body: adf } },
    ]);
    f.setSites([sites[1]]);
    expect((await call("get_issue", { cloudId: siteA, issueKey: "TEAM-1" })).status).toBe(403);
    f.setActor(f.other);
    expect((await call("list_sites")).ok).toBe(false);
    expect(f.operations).toHaveLength(6);
    f.setActor(f.owner);
    const before = f.provider.mock.calls.length;
    expect((await f.request(`/${direct.id}`, "DELETE")).status).toBe(200);
    expect(await f.db.googleWorkspaceStore!.getGrant(f.owner, "jira", direct.id)).toBeNull();
    expect((await call("list_sites")).ok).toBe(false);
    expect(f.provider).toHaveBeenCalledTimes(before);
  } finally { await f.close(); }
});

it("serializes rotating refresh and keeps explicit cleanup of a retired Jira connection", async () => {
  const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  const createConnectToken = vi.fn(async () => ({ connectLinkUrl: "https://pipedream.com/fixture" }));
  const f = await fixture({ revokeAccount, createConnectToken, getAppInfo: vi.fn(async () => ({})) } as unknown as PipedreamConnectClient);
  try {
    await f.db.updatePipedreamExternalId(f.owner, "fixture-owner");
    const legacy = await f.db.connectService({ userId: f.owner, service: "jira", pipedreamAccountId: "fixture-legacy-jira",
      accountLabel: "Work", scopes: [] });
    const direct = await connect(f);
    expect(createConnectToken).not.toHaveBeenCalled();
    let release!: () => void;
    f.holdRefresh(new Promise<void>(resolve => { release = resolve; }));
    const refresh = () => f.request(`/${direct.id}/refresh`, "POST");
    const first = refresh();
    try {
      await vi.waitFor(() => expect(f.provider.mock.calls.filter(([, init]) => String(init?.body).includes('"refresh_token"'))).toHaveLength(1));
      expect((await refresh()).ok).toBe(false);
    } finally { release(); }
    expect((await first).status).toBe(200);
    f.retire();
    const legacyCall = f.request("/call", "POST", { service: "jira", action: "list_sites", label: "Work", connectionId: legacy.id });
    expect((await legacyCall).status).toBe(409);
    expect((await f.request(`/${legacy.id}/refresh`, "POST")).status).toBe(409);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(502);
    expect((await f.request(`/${legacy.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["fixture-legacy-jira"], ["fixture-legacy-jira"]]);
    f.revokeAtlassian();
    expect((await refresh()).status).toBe(409);
    expect((await f.db.getConnectedService(direct.id))?.status).toBe("expired");
  } finally { await f.close(); }
});

it("adds Jira without narrowing an earlier shared provider check", async () => {
  const { db } = await createTestIntegrationDb();
  const store = db.googleWorkspaceStore!;
  try {
    await store.migrate();
    const owner = (await db.createUser({ clerkId: "jira-upgrade", handle: "jira-upgrade", displayName: "Owner",
      email: "owner@example.test", containerId: "jira-upgrade" })).id;
    await db.raw(`ALTER TABLE matrix_google_workspace_credentials
      DROP CONSTRAINT matrix_google_workspace_credentials_service_check_v2,
      ADD CONSTRAINT matrix_google_workspace_credentials_service_check_v2
        CHECK (service IN ('google_drive', 'google_sheets', '0-future-provider'))`, []);
    for (const service of ["google_sheets", "0-future-provider"]) {
      const connection = await db.connectService({ userId: owner, service, pipedreamAccountId: `fixture-${service}`,
        accountLabel: service, scopes: [] });
      await db.raw(`INSERT INTO matrix_google_workspace_credentials
        (connection_id, user_id, service, subject, encrypted, revision, revoking)
        VALUES ($1, $2, $3, 'fixture-subject', 'encrypted-grant', gen_random_uuid(), true)`, [connection.id, owner, service]);
    }
    const grants = "SELECT * FROM matrix_google_workspace_credentials WHERE user_id = $1 ORDER BY service";
    const prior = await db.raw(grants, [owner]);
    expect(prior.rows).toHaveLength(2);
    await store.migrate();
    await store.migrate();
    expect(await db.raw(grants, [owner])).toEqual(prior);
    const jira = await store.connect({ owner, service: "jira", subject: "712020:jira-owner", email: null,
      scopes, encrypt: () => "encrypted-jira" });
    expect(await store.getGrant(owner, "jira", jira.id)).toMatchObject({ status: "active", revoking: false });
  } finally { await db.destroy(); }
});
