import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SLACK_CONNECT_AUTHORIZE_PATH, SLACK_CONNECT_CALLBACK_PATH, isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createGoogleWorkspaceRuntime } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createSlackConnectOAuth } from "../../packages/gateway/src/integrations/slack-connect-apps/oauth.js";
import { createSlackConnectAction, SLACK_CONNECT_SCOPES } from "../../packages/gateway/src/integrations/slack-connect-apps/transport.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const prefix = "/api/integrations";
const identity = (workspace: string) => ({ ok: true, team_id: workspace, user_id: "U001", team: `Acme ${workspace}`, user: "Owner" });
const channels = { ok: true, channels: [{ id: "C01" }], response_metadata: { next_cursor: "p2" } };

describe("Slack in Connect Apps", () => {
  let db: PlatformDb;
  let owner: string;
  let other: string;
  let actor: string;
  let retired: boolean;
  let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
  beforeEach(async () => {
    ({ db } = await createTestIntegrationDb());
    await db.googleWorkspaceStore!.migrate();
    owner = (await db.createUser({ clerkId: "user_slack", handle: "slack-owner", displayName: "Owner",
      email: "owner@example.test", containerId: "slack-owner" })).id;
    other = (await db.createUser({ clerkId: "user_other", handle: "slack-other", displayName: "Other",
      email: "other@example.test", containerId: "slack-other" })).id;
    actor = owner;
    retired = false;
    fetcher = vi.fn<typeof fetch>();
  });
  afterEach(async () => { await db.destroy(); });

  function fixture(pipedream?: PipedreamConnectClient) {
    const runtime = createGoogleWorkspaceRuntime({ store: db.googleWorkspaceStore!, slackEncryptionKey: Buffer.alloc(32, 99),
      browserOrigin: origin, isEnabled: async (_id, service) => service === "slack",
      isLegacyRetired: async (id, service) => retired && id === owner && service === "slack",
      providers: { slack: { oauth: createSlackConnectOAuth({ clientId: "123.456", clientSecret: "fixture-secret",
        redirectUri: origin + SLACK_CONNECT_CALLBACK_PATH, fetcher }), action: createSlackConnectAction({ fetcher }) } },
    });
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor, googleWorkspace: runtime, pipedream });
    const send = (path: string, method: string, data?: unknown) => routes.request(path, { method,
      ...(data ? { headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {}),
    });
    return { routes, send };
  }

  async function connect({ routes, send }: ReturnType<typeof fixture>, workspace: string, redirectUri?: string, label?: string) {
    const response = await send("/connect", "POST", { service: "slack", redirectUri, label });
    expect(response.status).toBe(200);
    const { url } = await response.json();
    const launch = new URL(url);
    expect(isMatrixOAuthAuthorizeUrl(url, "slack", origin)).toBe(true);
    expect(isMatrixOAuthAuthorizeUrl(url, "linear", origin)).toBe(false);
    expect(launch.pathname).toBe(SLACK_CONNECT_AUTHORIZE_PATH);
    const authorize = launch.pathname.slice(prefix.length) + launch.search;
    actor = other;
    expect((await routes.request(authorize)).status).toBe(403);
    actor = owner;
    const browser = await routes.request(authorize);
    expect(browser.status).toBe(302);
    expect(new URL(browser.headers.get("location")!).origin).toBe("https://slack.com");
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const callback = SLACK_CONNECT_CALLBACK_PATH.slice(prefix.length) + launch.search + "&code=provider-code";
    expect((await routes.request(callback)).status).toBe(403);
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, team: { id: workspace },
      authed_user: { id: "U001", access_token: `xoxp-${workspace}`, token_type: "user", scope: SLACK_CONNECT_SCOPES.join(",") } }));
    fetcher.mockResolvedValueOnce(Response.json(identity(workspace)));
    const finished = await routes.request(callback, { headers: { cookie } });
    expect(finished.status).toBe(redirectUri ? 302 : 200);
    if (redirectUri) expect(finished.headers.get("location")).toBe(redirectUri);
    expect((await routes.request(callback, { headers: { cookie } })).status).toBe(400);
    const rows = await db.listConnectedServices(owner);
    return rows.find(row => row.account_label === (label ?? `Owner · Acme ${workspace}`))!;
  }

  it("upgrades the existing consent table and reads only the selected Slack grant without Pipedream", async () => {
    const store = db.googleWorkspaceStore!;
    await db.raw(`ALTER TABLE matrix_google_workspace_credentials
      DROP CONSTRAINT matrix_google_workspace_credentials_service_check_v2,
      ADD CONSTRAINT matrix_google_workspace_credentials_service_check_v2
        CHECK (service IN ('google_drive', 'google_calendar', 'google_docs', 'google_sheets', 'google_contacts', 'google_slides', 'linear'))`, []);
    const linearExchange = await store.reserveLinearExchange(other, () => true);
    await store.recordLinearIssue(other, linearExchange, "sealed-test-issue");
    const linear = await store.connect({ owner: other, service: "linear", subject: "linear-user",
      linearExchange, linearRefs: ["a".repeat(64), "b".repeat(64)],
      email: "linear@example.test", scopes: [], encrypt: () => "encrypted-linear" });
    const linearBefore = await store.getGrant(other, "linear", linear.id);
    expect(linearBefore).toMatchObject({ subject: "linear-user", status: "active" });
    await store.migrate();
    const platform = fixture();
    const catalog = await platform.routes.request("/available");
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toContainEqual(expect.objectContaining({
      id: "slack", logoUrl: "https://a.slack-edge.com/9cc0056/img/icons/favicon-32.png",
    }));
    const first = await connect(platform, "T001");
    const second = await connect(platform, "T002", "matrixos://integrations");
    expect(first).toMatchObject({ service: "slack", user_id: owner, account_label: "Owner · Acme T001", account_email: null });
    expect(first.id).not.toBe(second.id);
    await store.migrate();
    expect(await store.getGrant(other, "linear", linear.id)).toEqual(linearBefore);
    await expect(db.googleWorkspaceStore!.getGrant(owner, "slack", first.id)).resolves.toMatchObject({ subject: "T001:U001" });
    await expect(db.googleWorkspaceStore!.getGrant(owner, "slack", second.id)).resolves.toMatchObject({ subject: "T002:U001" });
    await expect(db.googleWorkspaceStore!.getGrant(other, "slack", second.id)).resolves.toBeNull();
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();

    const read = { service: "slack", action: "list_channels", label: first.account_label, galleryImport: true,
      accountBinding: { service: "slack", connectionId: first.id, accountLabel: first.account_label, expectedEmail: null } };
    actor = other;
    expect((await platform.send("/read-call", "POST", read)).status).toBe(400);
    actor = owner;
    expect((await platform.send("/read-call", "POST", { ...read, action: "send_message" })).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(4);
    fetcher.mockResolvedValueOnce(Response.json(channels));
    expect(await (await platform.send("/read-call", "POST", read)).json()).toMatchObject({ data: channels });
    expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer xoxp-T001");
    fetcher.mockResolvedValueOnce(Response.json({ ok: false, error: "token_revoked" }));
    expect((await platform.send("/read-call", "POST", read)).status).toBe(409);
    expect((await db.getConnectedService(first.id))?.status).toBe("expired");
    expect((await db.getConnectedService(second.id))?.status).toBe("active");
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, revoked: true }));
    expect((await platform.send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect((await db.listConnectedServices(owner)).map(row => row.id)).toEqual([second.id]);
  });

  it("never sends a channel post when the caller puts the reply target outside params", async () => {
    const platform = fixture();
    const connection = await connect(platform, "T001");
    const call = { service: "slack", action: "send_message", connectionId: connection.id };
    const params = { channel: "C001", text: "Reply" };
    const target = "123.456000";
    fetcher.mockClear().mockImplementation(async () => Response.json({ ok: true, channel: "C001", ts: "124.000" }));
    for (const key of ["thread_ts", "threadTs", "ts"]) {
      const response = await platform.send("/call", "POST", { ...call, params, [key]: target });
      expect(response.status).toBe(400);
      expect(fetcher).not.toHaveBeenCalled();
    }
    const reply = { ...params, thread_ts: target };
    expect((await platform.send("/call", "POST", { ...call, params: reply, thread_ts: "321.654" })).status).toBe(400);
    expect((await platform.send("/call", "POST", { ...call, params: reply })).status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetcher.mock.lastCall?.[1]?.body))).toEqual(reply);
  });

  it("returns a safe permission error on both action routes without expiring the grant", async () => {
    const platform = fixture();
    const connection = await connect(platform, "T001");
    const action = { service: "slack", action: "list_channels", connectionId: connection.id, label: connection.account_label };

    for (const [path, error] of [["/call", "missing_scope"], ["/read-call", "not_in_channel"]] as const) {
      fetcher.mockResolvedValueOnce(Response.json({ ok: false, error }));
      const response = await platform.send(path, "POST", action);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "Integration access denied. Check the connected account's permissions." });
    }

    expect((await db.getConnectedService(connection.id))?.status).toBe("active");
  });

  it("refreshes the selected legacy Slack account without restoring a replaced or revoked grant", async () => {
    const old = await db.connectService({ userId: owner, service: "slack", pipedreamAccountId: "apn_slack",
      accountLabel: "Work", scopes: [] });
    await db.updateServiceStatus(old.id, "expired");
    expect(await db.refreshLegacyService({ ...old, pipedream_account_id: "apn_previous" })).toBe(false);
    expect((await db.getConnectedService(old.id))?.status).toBe("expired");

    const { send } = fixture({ getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient);
    expect((await send(`/${old.id}/refresh`, "POST")).status).toBe(200);
    expect((await db.getConnectedService(old.id))?.status).toBe("active");

    await db.disconnectService(old.id);
    expect(await db.refreshLegacyService(old)).toBe(false);
    expect((await db.getConnectedService(old.id))?.status).toBe("revoked");
  });

  it("blocks the retired owner's legacy Slack action and leaves revocation retryable", async () => {
    const old = await db.connectService({ userId: owner, service: "slack", pipedreamAccountId: "apn_slack",
      accountLabel: "Work", scopes: [] });
    const proxyGet = vi.fn(async () => channels);
    const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
    const platform = fixture({ proxyGet, revokeAccount } as unknown as PipedreamConnectClient);
    const direct = await connect(platform, "T001", undefined, "Work");
    const call = { service: "slack", action: "list_channels", connectionId: old.id };
    expect((await platform.send("/call", "POST", call)).status).toBe(200);
    expect(proxyGet).toHaveBeenCalledOnce();
    retired = true;
    expect((await platform.send("/call", "POST", call)).status).toBe(409);
    expect((await platform.send(`/${old.id}/refresh`, "POST")).status).toBe(409);
    expect(proxyGet).toHaveBeenCalledOnce();
    fetcher.mockResolvedValueOnce(Response.json(channels));
    expect((await platform.send("/call", "POST", { ...call, connectionId: direct.id })).status).toBe(200);
    expect((await platform.send(`/${old.id}`, "DELETE")).status).toBe(502);
    expect((await db.getConnectedService(old.id))?.status).toBe("active");
    expect((await platform.send(`/${old.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["apn_slack"], ["apn_slack"]]);
    expect((await db.getConnectedService(direct.id))?.status).toBe("active");
  });
});
