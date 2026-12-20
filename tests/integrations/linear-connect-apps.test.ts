import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINEAR_AUTHORIZE_PATH, LINEAR_CALLBACK_PATH, isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createGoogleWorkspaceRuntime } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { createLinearOAuth } from "../../packages/gateway/src/integrations/linear/oauth.js";
import { createLinearAction } from "../../packages/gateway/src/integrations/linear/transport.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const fixtureLabel = "Work";
const prefix = "/api/integrations";
const accountResponse = { data: { viewer: { id: "linear-user", email: "work@example.test" }, organization: { id: "workspace" } } };
const issueResponse = { data: { issues: { nodes: [{ id: "issue" }], pageInfo: { hasNextPage: true, endCursor: "next" } } } };

describe("Direct Linear through Connect Apps", () => {
  let db: PlatformDb;
  let owner: string;
  let other: string;
  let actor: string;
  let enabled: boolean;
  let retired: boolean;
  let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
  beforeEach(async () => {
    ({ db } = await createTestIntegrationDb());
    await db.googleWorkspaceStore!.migrate();
    owner = (await db.createUser({ clerkId: "user_linear", handle: "linear-owner", displayName: "Owner",
      email: "owner@example.test", containerId: "linear-test" })).id;
    other = (await db.createUser({ clerkId: "user_other", handle: "linear-other", displayName: "Other",
      email: "other@example.test", containerId: "linear-other" })).id;
    actor = owner;
    enabled = true;
    retired = false;
    fetcher = vi.fn<typeof fetch>();
  });
  afterEach(async () => { await db.destroy(); });

  function fixture(pipedream?: PipedreamConnectClient) {
    const runtime = createGoogleWorkspaceRuntime({ store: db.googleWorkspaceStore!, linearEncryptionKey: Buffer.alloc(32, 54),
      browserOrigin: origin, isEnabled: async (_id, service) => enabled && service === "linear",
      isLegacyRetired: async (id, service) => retired && id === owner && service === "linear",
      providers: { linear: { oauth: createLinearOAuth({ clientId: "fixture-client", clientSecret: "fixture-secret",
        redirectUri: origin + LINEAR_CALLBACK_PATH, fetcher }), action: createLinearAction({ fetcher }) } },
    });
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor, googleWorkspace: runtime, pipedream });
    const send = (path: string, method: string, data?: unknown) => routes.request(path, { method,
      ...(data ? { headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {}),
    });
    return { routes, send, runtime };
  }

  async function connect({ routes, send }: ReturnType<typeof fixture>, verifyOwner = false, workspace = "workspace", redirectUri?: string) {
    const response = await send("/connect", "POST", { service: "linear", label: fixtureLabel, redirectUri });
    expect(response.status).toBe(200);
    const { url } = await response.json();
    const launch = new URL(url);
    expect(isMatrixOAuthAuthorizeUrl(url, "linear", origin)).toBe(true);
    expect(isMatrixOAuthAuthorizeUrl(url, "google_drive", origin)).toBe(false);
    expect(isMatrixOAuthAuthorizeUrl(url.replace(origin, "https://other.example.test"), "linear", origin)).toBe(false);
    expect(launch.pathname).toBe(LINEAR_AUTHORIZE_PATH);
    const authorize = launch.pathname.slice(prefix.length) + launch.search;
    if (verifyOwner) {
      actor = other;
      expect((await routes.request(authorize)).status).toBe(403);
      actor = owner;
    }
    const browser = await routes.request(authorize);
    expect(browser.status).toBe(302);
    expect(new URL(browser.headers.get("location")!).origin).toBe("https://linear.app");
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const callback = LINEAR_CALLBACK_PATH.slice(prefix.length) + launch.search + "&code=provider-code";
    expect((await routes.request(callback)).status).toBe(403);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "owned-token", refresh_token: "refresh-token", expires_in: 86_400,
      token_type: "Bearer", scope: "read write" }));
    fetcher.mockResolvedValueOnce(Response.json({ data: { ...accountResponse.data, organization: { id: workspace } } }));
    const finished = await routes.request(callback, { headers: { cookie } });
    expect(finished.status).toBe(redirectUri ? 302 : 200);
    if (redirectUri) expect(finished.headers.get("location")).toBe(redirectUri);
    expect((await routes.request(callback, { headers: { cookie } })).status).toBe(400);
    return (await db.listConnectedServices(owner)).find(row => row.pipedream_account_id.startsWith("matrix_linear_"))!;
  }

  it("binds browser consent to one owner and supports scoped import and Core without Pipedream", async () => {
    const platform = fixture();
    expect(await (await platform.routes.request("/available")).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "linear", logoUrl: "https://linear.app/static/apple-touch-icon.png?v=2" }),
    ]));
    const account = await connect(platform, true);
    expect(account).toMatchObject({ service: "linear", user_id: owner, account_label: fixtureLabel, account_email: "work@example.test" });
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    await expect(db.googleWorkspaceStore!.getGrant(owner, "linear", account.id)).resolves.toMatchObject({ subject: "workspace:linear-user" });
    await expect(db.googleWorkspaceStore!.getGrant(other, "linear", account.id)).resolves.toBeNull();

    const call = { service: "linear", action: "list_issues", label: fixtureLabel, params: { after: "prior" } };
    const accountBinding = { service: "linear", connectionId: account.id, accountLabel: fixtureLabel, expectedEmail: "work@example.test" };
    const read = { ...call, accountBinding, galleryImport: true };
    const { send, routes, runtime } = platform;
    actor = other;
    expect((await send("/read-call", "POST", read)).status).toBe(400);
    actor = owner;
    expect((await send("/read-call", "POST", { ...read, accountBinding: { ...accountBinding, expectedEmail: "mismatch@example.test" } })).status).toBe(403);
    expect((await send("/read-call", "POST", { ...read, action: "create_issue", params: { teamId: "team", title: "Blocked" } })).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValueOnce(Response.json(issueResponse));
    expect(await (await send("/read-call", "POST", read)).json()).toMatchObject({ data: issueResponse });
    expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer owned-token");

    fetcher.mockResolvedValueOnce(Response.json(issueResponse));
    const direct = await send("/call", "POST", { ...call, connectionId: account.id });
    expect(direct.status).toBe(200);
    expect(await direct.json()).toMatchObject({ data: issueResponse });
    expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer owned-token");
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();

    const apps = createCoreConnectedApps({ db, googleWorkspace: runtime });
    const [app] = await apps.list(owner);
    expect(app).toMatchObject({ connectionId: account.id, serviceId: "linear" });
    expect(app!.tools).toHaveLength(9);
    expect(app!.tools.find(tool => tool.name === "create_workflow_state")?.risk).toBe("write");
    expect(await apps.list(other)).toEqual([]);
    const coreCall = { connectionId: account.id, action: "list_issues", signal: new AbortController().signal };
    await expect(apps.call({ ...coreCall, userId: other })).rejects.toMatchObject({ code: "forbidden" });
    fetcher.mockResolvedValueOnce(Response.json(issueResponse));
    await expect(apps.call({ ...coreCall, userId: owner })).resolves.toEqual(issueResponse);

    enabled = false;
    expect(await apps.list(owner)).toEqual([]);
    fetcher.mockResolvedValueOnce(new Response(null));
    expect((await routes.request(`/${account.id}`, { method: "DELETE" })).status).toBe(200);
    expect(fetcher.mock.lastCall?.[0]).toBe("https://api.linear.app/oauth/revoke");
    expect(await db.listConnectedServices(owner)).toEqual([]);
  });

  it("keeps separate workspace grants and serializes refresh token rotation with revocation", async () => {
    const platform = fixture();
    const account = await connect(platform);
    await connect(platform, false, "second-workspace", "matrixos://integrations");
    const accounts = await db.listConnectedServices(owner);
    expect(accounts).toHaveLength(2);
    const second = accounts.find(row => row.id !== account.id)!;
    await expect(db.googleWorkspaceStore!.getGrant(owner, "linear", second.id)).resolves.toMatchObject({
      subject: "second-workspace:linear-user",
    });

    const refreshEntered = Promise.withResolvers<void>();
    const providerReply = Promise.withResolvers<Response>();
    fetcher.mockImplementationOnce(async () => {
      refreshEntered.resolve();
      return providerReply.promise;
    });
    const first = platform.runtime.refresh(owner, "linear", account.id);
    await refreshEntered.promise;
    await expect(platform.runtime.refresh(owner, "linear", account.id)).rejects.toMatchObject({ code: "unavailable" });
    await expect(platform.runtime.revoke(owner, "linear", account.id)).resolves.toBe(false);
    providerReply.resolve(Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 86_400,
      token_type: "Bearer", scope: "read" }));
    await first;

    expect((await db.getConnectedService(account.id))?.scopes).toEqual(["read"]);
    expect((await db.getConnectedService(second.id))?.scopes).toEqual(["read", "write"]);
    const networkCalls = fetcher.mock.calls.length;
    expect((await platform.send("/call", "POST", { service: "linear", action: "create_issue", connectionId: account.id,
      params: { teamId: "team", title: "Blocked" } })).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(networkCalls);

    fetcher.mockResolvedValueOnce(new Response(null));
    await expect(platform.runtime.revoke(owner, "linear", account.id)).resolves.toBe(true);
    expect(String(fetcher.mock.lastCall?.[1]?.body)).toBe("token=new-refresh&token_type_hint=refresh_token");
    expect((await db.listConnectedServices(owner)).map(row => row.id)).toEqual([second.id]);
  });

  it("preserves exact coexisting connections until Linear retirement and leaves explicit legacy cleanup available", async () => {
    const old = await db.connectService({ userId: owner, service: "linear", pipedreamAccountId: "apn_linear",
      accountLabel: fixtureLabel, accountEmail: "legacy@example.test", scopes: [] });
    const proxyPost = vi.fn(async () => issueResponse);
    const createConnectToken = vi.fn(async () => ({ connectLinkUrl: "https://pipedream.com/connect?token=fixture" }));
    const getOAuthUrl = vi.fn((link: string, app: string) => `${link}&app=${app}`);
    const listAccounts = vi.fn(async () => [
      { id: "apn_late", app: "linear", email: "late@example.test" },
      { id: "apn_slack", app: "slack", email: "slack@example.test" },
    ]);
    const revokeAccount = vi.fn(async () => undefined);
    const pipedream = { proxyPost, createConnectToken, getOAuthUrl, listAccounts, revokeAccount,
      getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const platform = fixture(pipedream);
    const core = createCoreConnectedApps({ db, googleWorkspace: platform.runtime, pipedream });
    const direct = await connect(platform);
    const { send, routes } = platform;
    const read = { service: "linear", action: "list_issues", label: fixtureLabel };
    expect((await send("/call", "POST", read)).status).toBe(409);
    expect((await send("/read-call", "POST", read)).status).toBe(409);
    expect((await core.list(owner)).map(app => app.connectionId).sort()).toEqual([direct.id, old.id].sort());
    fetcher.mockResolvedValueOnce(Response.json(issueResponse));
    const scoped = await send("/read-call", "POST", { ...read, connectionId: direct.id });
    expect(await scoped.json()).toMatchObject({ data: issueResponse });
    fetcher.mockResolvedValueOnce(Response.json(issueResponse));
    expect((await send("/call", "POST", { ...read, connectionId: direct.id })).status).toBe(200);
    expect(proxyPost).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({ data: { issueCreate: { success: true, issue: { id: "created" } } } }));
    const write = await send("/call", "POST", { service: "linear", action: "create_issue", connectionId: direct.id,
      params: { teamId: "team", title: "Create in the selected workspace" } });
    expect(await write.json()).toMatchObject({ data: { data: { issueCreate: { success: true, issue: { id: "created" } } } } });

    enabled = false;
    expect(await (await send("/connect", "POST", { service: "linear" })).json()).toMatchObject({
      url: "https://pipedream.com/connect?token=fixture&app=linear",
    });
    expect(createConnectToken).toHaveBeenCalledOnce();
    expect((await send("/call", "POST", read)).status).toBe(409);
    expect((await send("/read-call", "POST", read)).status).toBe(409);
    expect(proxyPost).not.toHaveBeenCalled();
    expect((await send("/call", "POST", { ...read, connectionId: old.id })).status).toBe(200);
    expect(proxyPost).toHaveBeenCalledOnce();

    enabled = true;
    retired = true;
    expect((await send("/call", "POST", { ...read, connectionId: old.id })).status).toBe(409);
    expect((await send("/read-call", "POST", { ...read, connectionId: old.id })).status).toBe(409);
    expect(await (await routes.request(`/${old.id}/status`)).json()).toMatchObject({ id: old.id, status: "reconnect_required" });
    expect(await (await routes.request(`/${direct.id}/status`)).json()).toMatchObject({ id: direct.id, status: "active" });
    expect((await core.list(owner)).map(app => app.connectionId)).toEqual([direct.id]);
    await expect(core.call({ userId: owner, connectionId: old.id, action: "list_issues", signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: "unavailable" });
    expect((await send("/call", "POST", read)).status).toBe(409);
    expect((await send("/read-call", "POST", read)).status).toBe(409);
    fetcher.mockResolvedValueOnce(Response.json(issueResponse));
    expect((await send("/read-call", "POST", { ...read, connectionId: direct.id })).status).toBe(200);
    expect((await send(`/${old.id}/refresh`, "POST")).status).toBe(409);
    expect(proxyPost).toHaveBeenCalledOnce();
    expect(await (await send("/sync", "POST")).json()).toMatchObject({ synced: 1 });
    expect(await (await routes.request("/")).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: old.id, status: "reconnect_required" }),
      expect.objectContaining({ id: direct.id, status: "active" }),
    ]));
    await db.updateAccountLabel(old.id, "Original");
    const original = { ...read, label: "Original" };
    expect((await send("/call", "POST", original)).status).toBe(409);
    enabled = false;
    expect((await send("/call", "POST", original)).status).toBe(200);
    expect((await send("/read-call", "POST", original)).status).toBe(200);
    expect(proxyPost).toHaveBeenCalledTimes(3);
    enabled = true;
    expect((await send(`/${old.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount).toHaveBeenCalledExactlyOnceWith("apn_linear");
  });
});
