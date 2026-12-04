import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { createPreviewDriveIntegration } from "../../packages/platform/src/preview-drive-integration.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createGoogleDriveAction, GOOGLE_DRIVE_SCOPE } from "../../packages/gateway/src/integrations/google-workspace/drive.js";
import { createGoogleWorkspaceOAuth, GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";
import { createGoogleWorkspaceRuntime } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";

const origin = "https://matrix.example.test";
const redirectUri = origin + GOOGLE_WORKSPACE_CALLBACK;

describe("Google Drive Connect Apps without Pipedream", () => {
  let db: PlatformDb;
  let owner: string;
  let other: string;
  let activeUser: string;
  let enabled: boolean;
  let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(async () => {
    ({ db } = await createTestIntegrationDb());
    await db.googleWorkspaceStore!.migrate();
    owner = (await db.createUser({ clerkId: "user_drive", handle: "drive", displayName: "Drive",
      email: "drive@example.test", containerId: "container_drive" })).id;
    other = (await db.createUser({ clerkId: "user_other", handle: "other", displayName: "Other",
      email: "other@example.test", containerId: "container_other" })).id;
    activeUser = owner;
    enabled = true;
    fetcher = vi.fn<typeof fetch>();
  });
  afterEach(async () => { await db.destroy(); });

  function fixture(options: { legacy?: PipedreamConnectClient; retire?: (id: string) => boolean } = {}) {
    const workspace = createGoogleWorkspaceRuntime({ store: db.googleWorkspaceStore!, encryptionKey: Buffer.alloc(32, 24),
      browserOrigin: origin, isEnabled: async () => enabled,
      isLegacyRetired: async id => options.retire?.(id) ?? false, providers: { google_drive: {
        oauth: createGoogleWorkspaceOAuth({ clientId: "123-test.apps.googleusercontent.com", clientSecret: "fixture-secret",
          redirectUri, scopes: [GOOGLE_DRIVE_SCOPE], fetcher }), action: createGoogleDriveAction({ fetcher }),
      } } });
    const dependencies = { db, webhookSecret: "", resolveUserId: async () => activeUser, googleWorkspace: workspace, pipedream: options.legacy };
    return { workspace, routes: createIntegrationRoutes(dependencies) };
  }

  it("retains explicit old-grant revocation while blocking retired Drive dispatch and imports", async () => {
    const old = await db.connectService({ userId: owner, service: "google_drive", pipedreamAccountId: "apn_old_drive",
      accountLabel: "old-drive", scopes: [] });
    const proxyGet = vi.fn(async () => ({ files: [] }));
    const listAccounts = vi.fn(async () => [{ id: "apn_inflight", app: "google_drive", email: "late@example.test" }]);
    const revokeAccount = vi.fn(async () => undefined);
    const legacy = { proxyGet, listAccounts, revokeAccount, getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    let retire = false;
    const { routes } = fixture({ legacy, retire: id => retire && id === owner });
    const send = (path: string, method: string, data?: unknown) => routes.request(path, { method,
      ...(data ? { headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {}),
    });
    const read = { service: "google_drive", action: "list_files", label: "old-drive", connectionId: old.id };
    expect((await send(`/${old.id}/refresh`, "POST")).status).toBe(200);
    retire = true;
    expect((await send(`/${old.id}/refresh`, "POST")).status).toBe(409);
    expect((await send("/read-call", "POST", read)).status).toBe(409);
    expect((await send("/call", "POST", read)).status).toBe(409);
    expect(proxyGet).not.toHaveBeenCalled();
    expect(await (await send("/sync", "POST")).json()).toMatchObject({ synced: 0 });
    expect(await (await routes.request("/")).json()).toMatchObject([{ id: old.id, status: "reconnect_required" }]);
    expect((await send(`/${old.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount).toHaveBeenCalledWith("apn_old_drive");
  });

  it("keeps a Google subject bound to one owner per service because Google revokes the project grant", async () => {
    const connect = (userId: string, service: "google_drive" | "google_calendar") => db.googleWorkspaceStore!.connect({
      owner: userId, service, subject: "same-provider-subject", email: "same@example.test", scopes: [GOOGLE_DRIVE_SCOPE],
      encrypt: () => "encrypted-fixture",
    });
    const account = await connect(owner, "google_drive");
    expect((await connect(owner, "google_drive")).id).toBe(account.id);
    await expect(connect(other, "google_drive")).rejects.toThrow();
    expect(await db.listConnectedServices(other)).toEqual([]);
    await expect(connect(other, "google_calendar")).resolves.toMatchObject({ user_id: other, service: "google_calendar" });
  });

  it.each([
    { replacement: false, expected: 200 },
    { replacement: true, expected: 502 },
  ])("handles concurrent Drive refreshes with replacement=$replacement", async ({ replacement, expected }) => {
    const { routes, workspace } = fixture();
    async function connect(refreshToken: string) {
      const url = new URL(await workspace.start(owner, "google_drive", "Owned Drive"));
      const state = url.searchParams.get("state")!;
      const { proof } = await workspace.authorize(owner, state);
      fetcher.mockResolvedValueOnce(Response.json({ access_token: "near-expiry-token", refresh_token: refreshToken,
        expires_in: 1, token_type: "Bearer", scope: `openid email ${GOOGLE_DRIVE_SCOPE}` }));
      fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-account", email: "google@example.test", email_verified: true }));
      return (await workspace.complete(state, proof, "provider-code"))!.connection;
    }
    const account = await connect("refresh-original");
    const releaseRefresh = Promise.withResolvers<void>();
    let pendingRefreshes = 0;
    const driveTokens: Array<string | null> = [];
    fetcher.mockImplementation(async (url, init) => {
      if (String(url) === "https://oauth2.googleapis.com/token") {
        const refreshNumber = ++pendingRefreshes;
        await releaseRefresh.promise;
        return Response.json({ access_token: `refreshed-${refreshNumber}`, expires_in: 3600, token_type: "Bearer" });
      }
      driveTokens.push(new Headers(init?.headers).get("authorization"));
      return Response.json({ files: [{ id: "shared-result" }] });
    });
    const read = () => routes.request("/read-call", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "google_drive", action: "list_files", label: account.account_label, connectionId: account.id }) });
    const requests = Promise.all([read(), read()]);
    try {
      await vi.waitFor(() => expect(pendingRefreshes).toBe(2));
      if (replacement) expect((await connect("refresh-replacement")).id).toBe(account.id);
    } finally {
      releaseRefresh.resolve();
    }
    const responses = await requests;
    expect(responses.map(response => response.status)).toEqual([expected, expected]);
    if (replacement) {
      expect(driveTokens).toEqual([]);
    } else {
      for (const response of responses) {
        expect(await response.json()).toMatchObject({ data: { files: [{ id: "shared-result" }] } });
      }
      expect(driveTokens).toHaveLength(2);
      expect(driveTokens[0]).toMatch(/^Bearer refreshed-[12]$/);
      expect(driveTokens[1]).toBe(driveTokens[0]);
    }
  });

  it("connects, reads, and explicitly revokes a Drive account without a legacy client or external ID", async () => {
    const { routes, workspace } = fixture();
    const connect = await routes.request("/connect", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "google_drive", label: "Owned Drive" }) });
    expect(connect.status).toBe(200);
    const launch = new URL((await connect.json()).url);
    const authorize = launch.pathname.slice("/api/integrations".length) + launch.search;
    activeUser = other;
    expect((await routes.request(authorize)).status).toBe(403);
    activeUser = owner;
    const browser = await routes.request(authorize);
    expect(browser.status).toBe(302);
    expect(new URL(browser.headers.get("location")!).origin).toBe("https://accounts.google.com");
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const callback = `/google-workspace/oauth/callback${launch.search}&code=provider-code`;
    expect((await routes.request(callback)).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();

    fetcher.mockResolvedValueOnce(Response.json({ access_token: "owned-drive-token", refresh_token: "refresh-token", expires_in: 3600,
      token_type: "Bearer", scope: `openid email ${GOOGLE_DRIVE_SCOPE}` }));
    fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-account", email: "google@example.test", email_verified: true }));
    expect((await routes.request(callback, { headers: { cookie } })).status).toBe(200);
    expect((await routes.request(callback, { headers: { cookie } })).status).toBe(400);
    const account = (await db.listConnectedServices(owner))[0]!;
    expect(account).toMatchObject({ service: "google_drive", account_label: "Owned Drive", user_id: owner });
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();

    const call = () => routes.request("/read-call", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "google_drive", action: "list_files", label: account.account_label, connectionId: account.id }) });
    activeUser = other;
    expect((await call()).status).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(2);
    activeUser = owner;
    fetcher.mockResolvedValueOnce(Response.json({ files: [{ id: "file_123" }] }));
    expect(await (await call()).json()).toMatchObject({ data: { files: [{ id: "file_123" }] } });
    expect(new Headers(fetcher.mock.calls[2]![1]?.headers).get("authorization")).toBe("Bearer owned-drive-token");

    const apps = createCoreConnectedApps({ db, googleWorkspace: workspace });
    expect(await apps.list(owner)).toMatchObject([{ connectionId: account.id, serviceId: "google_drive" }]);
    expect(await apps.list(other)).toEqual([]);
    const coreCall = { connectionId: account.id, action: "list_files", signal: new AbortController().signal };
    await expect(apps.call({ ...coreCall, userId: other })).rejects.toMatchObject({ code: "forbidden" });
    fetcher.mockResolvedValueOnce(Response.json({ files: [{ id: "core_file" }] }));
    await expect(apps.call({ ...coreCall, userId: owner })).resolves.toEqual({ files: [{ id: "core_file" }] });

    const legacy = vi.fn(async () => { throw new Error("Unexpected legacy request"); });
    const preview = createPreviewDriveIntegration({ db, googleWorkspace: workspace,
      resolveUserId: async actor => actor === "actor-owner" ? owner : other,
      getService: () => undefined, getAction: () => undefined, executeAction: legacy,
    });
    const previewBinding = { connectionId: account.id, providerAccountId: account.pipedream_account_id, label: account.account_label };
    await expect(preview.execute("actor-viewer", previewBinding, { maxResults: 3 })).rejects.toThrow("account unavailable");
    fetcher.mockResolvedValueOnce(Response.json({ files: [{ id: "preview_file" }] }));
    await expect(preview.execute("actor-owner", previewBinding, { maxResults: 3 })).resolves.toEqual({ files: [{ id: "preview_file" }] });
    expect(legacy).not.toHaveBeenCalled();

    fetcher.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
    const expired = await routes.request(`/${account.id}/refresh`, { method: "POST" });
    expect(expired.status).toBe(409);
    expect(await (await routes.request(`/${account.id}/status`)).json()).toMatchObject({ status: "expired" });
    expect(await apps.list(owner)).toEqual([]);

    enabled = false;
    expect((await call()).ok).toBe(false);
    fetcher.mockResolvedValueOnce(new Response(null));
    expect((await routes.request(`/${account.id}`, { method: "DELETE" })).status).toBe(200);
    expect(String(fetcher.mock.lastCall![0])).toBe("https://oauth2.googleapis.com/revoke");
    expect(await db.listConnectedServices(owner)).toEqual([]);
  });
});
