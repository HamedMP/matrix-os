import { createHash } from "node:crypto";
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
const prefix = "/api/integrations";
const callback = prefix + "/airtable/oauth/callback";
const tokenUrl = "https://airtable.com/oauth2/v1/token";
const api = "https://api.airtable.com/v0";
const settings = { clientId: "fixture-airtable-app", clientSecret: "fixture-airtable-secret", redirectUri: origin + callback,
  encryptionKey: Buffer.alloc(32, 24).toString("base64url") };
const basicAuthorization = "Basic Zml4dHVyZS1haXJ0YWJsZS1hcHA6Zml4dHVyZS1haXJ0YWJsZS1zZWNyZXQ=";
const scopes = ["schema.bases:read", "data.records:read", "data.records:write", "user.email:read"];
const providerUser = "usrABCDEFGHIJKLMN";
const baseId = "appABCDEFGHIJKLMN";
const otherBase = "app0123456789ABCD";
const tableId = "tblABCDEFGHIJKLMN";
const recordId = "recABCDEFGHIJKLMN";
const offset = "itr1/page+one";
const record = { id: recordId, createdTime: "2026-11-30T14:00:00.000Z", fields: { Name: "Release", Done: false } };
const post = (body: Record<string, unknown> = {}) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const tokenReply = (access: string, refresh: string) => Response.json({
  access_token: access, refresh_token: refresh, token_type: "Bearer ", expires_in: 3600, refresh_expires_in: 5_184_000, scope: scopes.join(" "),
});
const whoami = (id = providerUser) => Response.json({ id, email: "person@example.test", scopes });

afterEach(() => vi.unstubAllGlobals());

it("connects two Airtable grants for one provider user, routes all five exact actions, and preserves owner approval and cleanup", async () => {
  const { db } = await createTestIntegrationDb();
  const owner = (await db.createUser({ clerkId: "user_airtable", handle: "airtable-owner", displayName: "Owner",
    email: "owner@example.test", containerId: "airtable-owner" })).id;
  const other = (await db.createUser({ clerkId: "user_other", handle: "airtable-other", displayName: "Other",
    email: "other@example.test", containerId: "airtable-other" })).id;
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  let actor = owner;
  let enabled = false;
  let retired = false;
  const configurations = {
    googleDrive: { clientId: "123-fixture.apps.googleusercontent.com", clientSecret: "fixture-google-secret",
      redirectUri: origin + prefix + "/google-workspace/oauth/callback", encryptionKey: Buffer.alloc(32, 25).toString("base64url") },
    airtable: settings,
  };
  const runtime = await createConfiguredGoogleWorkspace({ db, ...configurations,
    isEnabled: async (id, service) => enabled && id === owner && service === "airtable",
    isLegacyRetired: async (id, service) => retired && id === owner && service === "airtable",
    admit: async (_id, work) => work() });
  try {
    const deps = { db, googleWorkspace: runtime.runtime, webhookSecret: "", resolveUserId: async () => actor };
    const app = createIntegrationRoutes(deps);
    const redirectUri = nativeMobileTargetPolicy().integrationRedirectUri;
    const start = () => app.request("/connect", post({ service: "airtable", label: "Work", redirectUri }));
    expect((await start()).status).toBe(503);
    enabled = true;
    async function connect(access: string, refresh: string) {
      const started = await start();
      expect(started.status).toBe(200);
      const launch = new URL((await started.json()).url);
      expect(isMatrixOAuthAuthorizeUrl(launch.href, "airtable", origin)).toBe(true);
      expect(isMatrixOAuthAuthorizeUrl(launch.href, "notion", origin)).toBe(false);
      actor = other;
      expect((await app.request(launch.pathname.slice(prefix.length) + launch.search)).status).toBe(403);
      actor = owner;
      const browser = await app.request(launch.pathname.slice(prefix.length) + launch.search);
      expect(browser.status).toBe(302);
      const authorize = new URL(browser.headers.get("location")!);
      expect(authorize.origin + authorize.pathname).toBe("https://airtable.com/oauth2/v1/authorize");
      expect(Object.fromEntries(authorize.searchParams)).toEqual({ response_type: "code", client_id: settings.clientId,
        redirect_uri: settings.redirectUri, state: launch.searchParams.get("state"), scope: scopes.join(" "),
        code_challenge_method: "S256", code_challenge: expect.stringMatching(/^[\w-]{43}$/) });
      const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
      const returned = callback.slice(prefix.length) + launch.search + "&code=fixture-code";
      expect((await app.request(returned)).status).toBe(403);
      fetcher.mockResolvedValueOnce(tokenReply(access, refresh)).mockResolvedValueOnce(whoami());
      const completed = await app.request(returned, { headers: { cookie } });
      expect(completed.status).toBe(302);
      expect(completed.headers.get("location")).toBe(redirectUri);
      expect((await app.request(returned, { headers: { cookie } })).status).toBe(400);
      const [tokenTarget, tokenRequest] = fetcher.mock.calls.at(-2)!;
      const form = tokenRequest?.body as URLSearchParams;
      expect(tokenTarget).toBe(tokenUrl);
      expect(tokenRequest).toMatchObject({ method: "POST", redirect: "error", body: expect.any(URLSearchParams) });
      expect(new Headers(tokenRequest?.headers).get("authorization")).toBe(basicAuthorization);
      expect(Object.fromEntries(form)).toEqual({ grant_type: "authorization_code", code: "fixture-code",
        redirect_uri: settings.redirectUri, code_verifier: expect.stringMatching(/^[\w-]{43}$/) });
      expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(authorize.searchParams.get("code_challenge"));
      expect(fetcher.mock.lastCall).toEqual([api + "/meta/whoami", expect.objectContaining({ method: "GET", redirect: "error",
        headers: { Authorization: "Bearer " + access } })]);
      return (await db.listConnectedServices(owner)).map(row => row.id);
    }
    const [first] = await connect("access-one", "refresh-one");
    const connections = await connect("access-archive", "refresh-archive");
    expect(connections).toHaveLength(2);
    const second = connections.find(id => id !== first)!;
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    expect(parseAvailableIntegrations(await (await app.request("/available")).json())).toContainEqual(
      expect.objectContaining({ id: "airtable", logoUrl: "https://static.airtable.com/images/favicon/favicon-32x32.png" }),
    );

    const selection = { service: "airtable", label: "Work", connectionId: first };
    const fields = { Name: "Release", Done: false };
    const actions = [
      { action: "list_bases", params: { cursor: offset }, method: "GET", path: "/meta/bases?offset=itr1%2Fpage%2Bone",
        result: { bases: [{ id: baseId, name: "One", permissionLevel: "create" }], offset } },
      { action: "list_tables", params: { baseId }, method: "GET", path: `/meta/bases/${baseId}/tables`,
        result: { tables: [{ id: tableId, name: "Tasks", fields: [{ id: "fldABCDEFGHIJKLMN", name: "Name", type: "singleLineText" }] }] } },
      { action: "list_records", params: { baseId, tableId, limit: 10, cursor: offset }, method: "GET",
        path: `/${baseId}/${tableId}?pageSize=10&offset=itr1%2Fpage%2Bone`, result: { records: [record], offset } },
      { action: "create_record", params: { baseId, tableId, fields }, method: "POST", path: `/${baseId}/${tableId}`,
        body: { fields, typecast: false }, result: record },
      { action: "update_record", params: { baseId, tableId, recordId, fields: { Done: true } }, method: "PATCH",
        path: `/${baseId}/${tableId}/${recordId}`, body: { fields: { Done: true }, typecast: false }, result: { ...record, fields: { ...fields, Done: true } } },
    ];
    const read = { ...selection, action: "list_records", params: { baseId, tableId }, galleryImport: true,
      accountBinding: { service: "airtable", accountLabel: "Work", connectionId: first, expectedEmail: "person@example.test" } };
    actor = other;
    expect((await app.request("/read-call", post(read))).ok).toBe(false);
    actor = owner;
    expect(fetcher).toHaveBeenCalledTimes(4);
    const apps = createCoreConnectedApps({ db, googleWorkspace: runtime.runtime });
    const listServers = async () => [];
    const core = new CoreToolService({ apps, approvals: db, broker: { list: listServers, describe: vi.fn(), callSelectedTool: vi.fn() } });
    const coreService = (await core.listServices(owner)).find(entry => entry.serverId === first)!;
    expect(coreService).toBeDefined();
    const coreCaller: CoreCaller = { userId: owner, actorId: "user_airtable", entryPoint: "external_mcp", externalClientId: "airtable-client" };
    const approvals = new Hono();
    registerCoreOwnerApprovalRoutes(approvals, { store: db, listServers,
      serviceSlugs: ownerId => core.serviceSlugs(ownerId), requireUser: async () => actor });

    for (const action of actions) {
      fetcher.mockResolvedValueOnce(Response.json(action.result));
      const payload = { ...selection, action: action.action, params: action.params };
      if (action.method !== "GET") expect((await app.request("/read-call", post(payload))).status).toBe(403);
      if (action.action === "update_record") {
        const input = { service: coreService.service, tool: action.action, arguments: action.params };
        const pending = await core.callTool(coreCaller, input);
        expect(pending.status).toBe("pending_approval");
        if (pending.status !== "pending_approval") throw new Error("Missing Airtable approval");
        const approvalRoute = `/core/external-approvals/${pending.approvalId}`;
        actor = other;
        expect((await approvals.request(approvalRoute, post({ decision: "approve" }))).status).toBe(409);
        actor = owner;
        expect(await (await approvals.request(approvalRoute, post({ decision: "approve" }))).json()).toEqual({ status: "approved" });
        const approved = { ...input, approvalId: pending.approvalId };
        await expect(core.callTool(coreCaller, { ...approved, arguments: { ...action.params, baseId: otherBase } }))
          .rejects.toMatchObject({ code: "forbidden" });
        expect(fetcher).toHaveBeenCalledTimes(8);
        await expect(core.callTool(coreCaller, approved)).resolves.toMatchObject({ status: "ok", text: expect.stringContaining(recordId) });
        await expect(core.callTool(coreCaller, approved)).rejects.toMatchObject({ code: "forbidden" });
      } else {
        const input = action.action === "list_records" ? { ...read, params: action.params } : payload;
        expect(await (await app.request(action.method === "GET" ? "/read-call" : "/call", post(input))).json()).toMatchObject({ data: action.result });
      }
      const [url, init] = fetcher.mock.lastCall!;
      expect(url).toBe(api + action.path);
      expect(init).toMatchObject({ method: action.method, redirect: "error", body: action.body ? JSON.stringify(action.body) : undefined });
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access-one");
    }

    fetcher.mockResolvedValueOnce(Response.json({ bases: [{ id: otherBase, name: "Archive", permissionLevel: "read" }] }));
    const archive = await app.request("/read-call", post({ ...selection, connectionId: second, action: "list_bases" }));
    expect(await archive.json()).toMatchObject({ data: { bases: [{ id: otherBase }] } });
    expect(new Headers(fetcher.mock.lastCall![1]?.headers).get("authorization")).toBe("Bearer access-archive");

    fetcher.mockResolvedValueOnce(Response.json({ error: "INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND" }, { status: 403 }));
    const beforeDenied = fetcher.mock.calls.length;
    expect((await app.request("/read-call", post({ ...read, params: { baseId: otherBase, tableId } }))).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(beforeDenied + 1);
    expect(new Headers(fetcher.mock.lastCall![1]?.headers).get("authorization")).toBe("Bearer access-one");

    const admitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    fetcher.mockImplementationOnce(async () => {
      admitted.resolve();
      await release.promise;
      return tokenReply("access-two", "refresh-two");
    }).mockResolvedValueOnce(whoami());
    const refresh = () => app.request(`/${first}/refresh`, post());
    const rotating = refresh();
    await Promise.race([admitted.promise, rotating.then(response => {
      throw new Error(`Refresh stopped before provider dispatch with status ${response.status}`);
    })]);
    try {
      expect((await refresh()).status).toBe(502);
      expect(fetcher).toHaveBeenCalledTimes(beforeDenied + 2);
    } finally {
      release.resolve();
    }
    expect((await rotating).status).toBe(200);
    const [refreshTarget, refreshRequest] = fetcher.mock.calls.at(-2)!;
    expect(refreshTarget).toBe(tokenUrl);
    expect(String(refreshRequest?.body)).toBe("grant_type=refresh_token&refresh_token=refresh-one");
    expect(new Headers(refreshRequest?.headers).get("authorization")).toBe(basicAuthorization);
    fetcher.mockResolvedValueOnce(Response.json({ records: [record] }));
    expect((await app.request("/read-call", post(read))).status).toBe(200);
    expect(new Headers(fetcher.mock.lastCall![1]?.headers).get("authorization")).toBe("Bearer access-two");

    fetcher.mockResolvedValueOnce(tokenReply("access-wrong-user", "refresh-wrong-user")).mockResolvedValueOnce(whoami("usr0123456789ABCD"));
    expect((await refresh()).status).toBe(409);
    expect((await db.getConnectedService(first))?.status).toBe("expired");
    const afterRotation = fetcher.mock.calls.length;
    expect((await app.request("/read-call", post(read))).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(afterRotation);

    const legacy = await db.connectService({ userId: owner, service: "airtable", pipedreamAccountId: "apn_legacy_airtable",
      accountLabel: "Work", scopes: [] });
    retired = true;
    const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
    const proxyGet = vi.fn();
    const pipedream = { revokeAccount, proxyGet, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const withLegacy = createIntegrationRoutes({ ...deps, pipedream });
    expect((await withLegacy.request("/read-call", post({ ...selection, connectionId: legacy.id, action: "list_bases" }))).status).toBe(409);
    expect((await withLegacy.request(`/${legacy.id}/refresh`, post())).status).toBe(409);
    expect(proxyGet).not.toHaveBeenCalled();
    expect((await withLegacy.request(`/${legacy.id}`, { method: "DELETE" })).status).toBe(502);
    expect((await withLegacy.request(`/${legacy.id}`, { method: "DELETE" })).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["apn_legacy_airtable"], ["apn_legacy_airtable"]]);
    expect((await app.request(`/${first}`, { method: "DELETE" })).status).toBe(200);
    expect(await db.googleWorkspaceStore?.getGrant(owner, "airtable", first)).toBeNull();
    expect((await db.listConnectedServices(owner)).map(row => row.id)).toEqual([second]);
    expect(fetcher).toHaveBeenCalledTimes(afterRotation);
  } finally {
    await runtime.close();
    await db.destroy();
  }
});
