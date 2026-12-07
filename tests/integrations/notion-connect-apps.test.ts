import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl, nativeMobileTargetPolicy, parseAvailableIntegrations } from "@matrix-os/contracts";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { CoreToolService, type CoreCaller } from "../../packages/gateway/src/integrations/custom-mcp/core-tools.js";
import { registerCoreOwnerApprovalRoutes } from "../../packages/gateway/src/integrations/custom-mcp/core-owner-approval-routes.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const api = "https://api.notion.com";
const prefix = "/api/integrations";
const callback = prefix + "/notion/oauth/callback";
const userId = "d941cf45-17a2-4513-b9a0-f48a977d2e5a";
const workspaceId = "7e13ec66-3863-4689-bfd0-b01cb783347c";
const botId = "a747772e-5d9c-47ac-ab93-aed58098ee88";
const pageId = "8eacf640-d38e-455e-a301-e9608b7efbf9";
const next = "fixture_cursor";
const clientId = "6a3ac380-8f25-4178-87c1-5d8448bfb53c";
const settings = { clientId, clientSecret: "fixture-notion-secret", redirectUri: origin + callback,
  encryptionKey: Buffer.alloc(32, 24).toString("base64url") };
const reply = (access: string, refresh: string, workspace = workspaceId) => Response.json({
  access_token: access, refresh_token: refresh, token_type: "bearer", bot_id: botId, workspace_id: workspace, workspace_name: "Notion test",
  owner: { type: "user", user: { id: userId, type: "person", person: { email: "person@example.test" } } },
});
const post = (body: Record<string, unknown> = {}) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const list = { object: "list", results: [{ object: "page", id: pageId }], next_cursor: next, has_more: true };
const page = { object: "page", id: pageId };
const properties = { title: { type: "title", title: [{ type: "text", text: { content: "Title" } }] } };
const children = [{ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: "Fixture" } }] } }];

afterEach(() => vi.unstubAllGlobals());

it("connects without Pipedream, preserves all action payloads and binds the grant to the selected workspace and owner", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_notion", handle: "notion-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "notion-owner" })).id;
  const other = (await db.createUser({ clerkId: "user_other", handle: "notion-other", displayName: "Other",
    email: "other@example.test", containerId: "notion-other" })).id;
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  let actor = owner;
  let enabled = false;
  let retired = false;
  const configured = await createConfiguredGoogleWorkspace({ db, notion: settings,
    isEnabled: async (id, service) => enabled && id === owner && service === "notion",
    isLegacyRetired: async (id, service) => retired && id === owner && service === "notion",
    admit: async (_id, work) => work() });
  try {
    const deps = { db, googleWorkspace: configured.runtime, webhookSecret: "", resolveUserId: async () => actor };
    const app = createIntegrationRoutes(deps);
    const redirectUri = nativeMobileTargetPolicy().integrationRedirectUri;
    const start = () => app.request("/connect", post({ service: "notion", label: "Work", redirectUri }));
    expect((await start()).status).toBe(503);
    enabled = true;
    const started = await start();
    expect(started.status).toBe(200);
    const launch = new URL((await started.json()).url);
    expect(isMatrixOAuthAuthorizeUrl(launch.href, "notion", origin)).toBe(true);
    expect(isMatrixOAuthAuthorizeUrl(launch.href, "slack", origin)).toBe(false);
    actor = other;
    expect((await app.request(launch.pathname.slice(prefix.length) + launch.search)).status).toBe(403);
    actor = owner;
    const browser = await app.request(launch.pathname.slice(prefix.length) + launch.search);
    expect(browser.status).toBe(302);
    const provider = new URL(browser.headers.get("location")!);
    expect(provider.origin + provider.pathname).toBe(api + "/v1/oauth/authorize");
    expect(Object.fromEntries(provider.searchParams)).toEqual({ owner: "user", response_type: "code",
      client_id: clientId, redirect_uri: settings.redirectUri, state: launch.searchParams.get("state") });
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const returned = callback.slice(prefix.length) + launch.search + "&code=fixture-code";
    expect((await app.request(returned)).status).toBe(403);
    fetcher.mockResolvedValueOnce(reply("access-one", "refresh-one"));
    const completed = await app.request(returned, { headers: { cookie } });
    expect(completed.status).toBe(302);
    expect(completed.headers.get("location")).toBe(redirectUri);
    expect((await app.request(returned, { headers: { cookie } })).status).toBe(400);
    expect(fetcher.mock.lastCall).toEqual([api + "/v1/oauth/token", expect.objectContaining({ method: "POST", redirect: "error",
      body: JSON.stringify({ grant_type: "authorization_code", code: "fixture-code", redirect_uri: settings.redirectUri }) })]);
    expect(new Headers(fetcher.mock.lastCall![1]?.headers).get("authorization")).toBe(
      "Basic " + Buffer.from(clientId + ":" + settings.clientSecret).toString("base64"));
    const direct = (await db.listConnectedServices(owner))[0]!;
    expect(direct).toMatchObject({ service: "notion", account_label: "Work", account_email: "person@example.test" });
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    expect(parseAvailableIntegrations(await (await app.request("/available")).json())).toContainEqual(
      expect.objectContaining({ id: "notion", logoUrl: "https://www.notion.com/front-static/favicon.ico" }),
    );

    const selection = { service: "notion", label: "Work", connectionId: direct.id };
    const read = { ...selection, action: "list_block_children", params: { blockId: pageId, pageSize: 10, startCursor: next },
      galleryImport: true, accountBinding: { service: "notion", accountLabel: "Work", connectionId: direct.id, expectedEmail: direct.account_email } };
    actor = other;
    expect((await app.request("/read-call", post(read))).ok).toBe(false);
    actor = owner;
    expect(fetcher).toHaveBeenCalledTimes(1);

    const filter = { property: "Done", checkbox: { equals: true } };
    const sorts = [{ timestamp: "created_time", direction: "ascending" }];
    const cases = [
      { action: read.action, params: read.params, method: "GET", path: `/v1/blocks/${pageId}/children?page_size=10&start_cursor=${next}`, result: list },
      { action: "search", params: { query: "Plan", filter: { property: "object", value: "database" }, startCursor: next },
        method: "POST", path: "/v1/search", body: { query: "Plan", filter: { property: "object", value: "database" }, page_size: 25, start_cursor: next }, result: list },
      { action: "get_page", params: { pageId }, method: "GET", path: `/v1/pages/${pageId}`, result: page },
      { action: "query_database", params: { databaseId: pageId, filter, sorts, pageSize: 5, startCursor: next }, method: "POST",
        path: `/v1/databases/${pageId}/query`, body: { filter, sorts, page_size: 5, start_cursor: next }, result: list },
      { action: "create_page", params: { parent: { page_id: pageId }, properties, children }, method: "POST", path: "/v1/pages",
        body: { parent: { page_id: pageId }, properties, children }, result: page },
      { action: "update_page", params: { pageId, properties }, method: "PATCH", path: `/v1/pages/${pageId}`, body: { properties }, result: page },
      { action: "append_blocks", params: { blockId: pageId, children }, method: "PATCH", path: `/v1/blocks/${pageId}/children`,
        body: { children }, result: { ...list, results: children } },
    ];
    const apps = createCoreConnectedApps({ db, googleWorkspace: configured.runtime });
    const listServers = async () => [];
    const core = new CoreToolService({ apps, approvals: db, broker: { list: listServers, describe: vi.fn(), callSelectedTool: vi.fn() } });
    const coreService = (await core.listServices(owner)).find(entry => entry.serverId === direct.id)!;
    expect(coreService).toBeDefined();
    const coreCaller: CoreCaller = { userId: owner, actorId: "user_notion", entryPoint: "external_mcp", externalClientId: "notion-client" };
    const approvals = new Hono();
    registerCoreOwnerApprovalRoutes(approvals, { store: db, listServers,
      serviceSlugs: ownerId => core.serviceSlugs(ownerId), requireUser: async () => actor });

    for (const entry of cases) {
      fetcher.mockResolvedValueOnce(Response.json(entry.result));
      if (entry.action === "append_blocks") {
        const input = { service: coreService.service, tool: entry.action, arguments: entry.params };
        const pending = await core.callTool(coreCaller, input);
        expect(pending.status).toBe("pending_approval");
        if (pending.status !== "pending_approval") throw new Error("Missing Notion approval");
        const approvalRoute = `/core/external-approvals/${pending.approvalId}`;
        actor = other;
        expect((await approvals.request(approvalRoute, post({ decision: "approve" }))).status).toBe(409);
        actor = owner;
        expect(await (await approvals.request(approvalRoute, post({ decision: "approve" }))).json()).toEqual({ status: "approved" });
        const approved = { ...input, approvalId: pending.approvalId };
        await expect(core.callTool(coreCaller, { ...approved, arguments: { blockId: pageId, children: [] } })).rejects.toMatchObject({ code: "forbidden" });
        expect(fetcher).toHaveBeenCalledTimes(7);
        await expect(core.callTool(coreCaller, approved)).resolves.toMatchObject({ status: "ok", text: expect.stringContaining("paragraph") });
        await expect(core.callTool(coreCaller, approved)).rejects.toMatchObject({ code: "forbidden" });
      } else {
        const payload = entry.action === read.action ? read : { ...selection, action: entry.action, params: entry.params };
        const isWrite = entry.action === "create_page" || entry.action === "update_page";
        if (isWrite) expect((await app.request("/read-call", post(payload))).status).toBe(403);
        expect(await (await app.request(isWrite ? "/call" : "/read-call", post(payload))).json()).toMatchObject({ data: entry.result });
      }
      const [url, init] = fetcher.mock.lastCall!;
      expect(url).toBe(api + entry.path);
      expect(init).toMatchObject({ method: entry.method, redirect: "error", body: entry.body ? JSON.stringify(entry.body) : undefined });
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer access-one");
      expect(headers.get("notion-version")).toBe("2022-06-28");
    }

    const admitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    fetcher.mockImplementationOnce(async () => {
      admitted.resolve();
      await release.promise;
      return reply("access-two", "refresh-two");
    });
    const refresh = () => app.request(`/${direct.id}/refresh`, post());
    const rotating = refresh();
    await Promise.race([admitted.promise, rotating.then(response => {
      throw new Error(`Refresh ended before the provider received it with status ${response.status}`);
    })]);
    try {
      expect((await refresh()).status).toBe(502);
      expect(fetcher).toHaveBeenCalledTimes(9);
    } finally {
      release.resolve();
    }
    expect((await rotating).status).toBe(200);
    expect(fetcher.mock.lastCall?.[1]?.body).toBe(JSON.stringify({ grant_type: "refresh_token", refresh_token: "refresh-one" }));
    fetcher.mockResolvedValueOnce(reply("wrong-workspace", "bad-refresh", "33695ef1-e575-489a-b3ac-2a7b3d825a1b"));
    expect((await app.request(`/${direct.id}/refresh`, post())).status).toBe(502);
    fetcher.mockResolvedValueOnce(Response.json(list));
    expect((await app.request("/read-call", post(read))).status).toBe(200);
    expect(new Headers(fetcher.mock.lastCall![1]?.headers).get("authorization")).toBe("Bearer access-two");
    fetcher.mockResolvedValueOnce(Response.json({ message: "provider detail" }, { status: 429, headers: { "Retry-After": "4" } }));
    const throttled = await app.request("/read-call", post(read));
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("retry-after")).toBe("4");
    expect(await throttled.text()).not.toContain("provider detail");

    const legacy = await db.connectService({ userId: owner, service: "notion", pipedreamAccountId: "apn_legacy_notions",
      accountLabel: "Work", scopes: [] });
    retired = true;
    const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
    const proxyGet = vi.fn();
    const pipedream = { revokeAccount, proxyGet, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const withLegacy = createIntegrationRoutes({ ...deps, pipedream });
    expect((await withLegacy.request("/read-call", post({ ...selection, connectionId: legacy.id, action: "get_page", params: { pageId } }))).status).toBe(409);
    expect((await withLegacy.request(`/${legacy.id}/refresh`, post())).status).toBe(409);
    expect(proxyGet).not.toHaveBeenCalled();
    expect((await withLegacy.request(`/${legacy.id}`, { method: "DELETE" })).status).toBe(502);
    expect((await withLegacy.request(`/${legacy.id}`, { method: "DELETE" })).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["apn_legacy_notions"], ["apn_legacy_notions"]]);
    fetcher.mockResolvedValueOnce(Response.json({ request_id: botId }));
    expect((await app.request(`/${direct.id}`, { method: "DELETE" })).status).toBe(200);
    expect(fetcher.mock.lastCall).toEqual([api + "/v1/oauth/revoke",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ token: "access-two" }) })]);
    expect(await db.listConnectedServices(owner)).toEqual([]);
  } finally {
    await configured.close();
    await db.destroy();
  }
});
