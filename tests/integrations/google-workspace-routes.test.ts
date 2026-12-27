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

  it("reports an invalid ownership transfer through both the call route and Core", async () => {
    const { routes, workspace } = fixture();
    const state = new URL(await workspace.start(owner, "google_drive", "Owned Drive")).searchParams.get("state")!;
    const { proof } = await workspace.authorize(owner, state);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "owned-drive-token", refresh_token: "refresh-token",
      expires_in: 3600, token_type: "Bearer", scope: `openid email ${GOOGLE_DRIVE_SCOPE}` }));
    fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-account", email: "google@example.test", email_verified: true }));
    const { connection } = (await workspace.complete(state, proof, "provider-code"))!;
    fetcher.mockClear().mockImplementation(async () => Response.json({ id: "permission_123" }));

    const call = { connectionId: connection.id, action: "share_file" };
    const params = { fileId: "file_123", email: "member@example.com", role: "owner" };
    const response = await routes.request("/call", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...call, service: "google_drive", label: connection.account_label, params }) });
    expect.soft(response.status).toBe(400);
    const apps = createCoreConnectedApps({ db, googleWorkspace: workspace });
    await expect.soft(apps.call({ ...call, userId: owner, arguments: params, signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: "invalid" });
    expect(fetcher).not.toHaveBeenCalled();
    const [app] = await apps.list(owner);
    expect(app?.tools.find(tool => tool.name === "share_file")?.inputSchema).toMatchObject({
      properties: { role: { anyOf: expect.arrayContaining([
        expect.objectContaining({ enum: ["reader", "commenter", "writer", "fileOrganizer", "organizer"] }),
      ]) } },
    });
  });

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
    expect(await (await send("/sync?service=google_drive", "POST")).json()).toMatchObject({
      synced: 0, services: [{ id: old.id, status: "reconnect_required" }],
    });
    expect(listAccounts).not.toHaveBeenCalled();
    expect(await (await send("/sync", "POST")).json()).toMatchObject({ synced: 0 });
    expect(listAccounts).toHaveBeenCalledTimes(1);
    expect(await (await routes.request("/")).json()).toMatchObject([{ id: old.id, status: "reconnect_required" }]);
    expect((await send(`/${old.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount).toHaveBeenCalledWith("apn_old_drive");
  });

  async function connectDrive(workspace: ReturnType<typeof createGoogleWorkspaceRuntime>, subject: string) {
    const state = new URL(await workspace.start(owner, "google_drive", "Work")).searchParams.get("state")!;
    const { proof } = await workspace.authorize(owner, state);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: subject + "-token", refresh_token: subject + "-refresh",
      expires_in: 3600, token_type: "Bearer", scope: `openid email ${GOOGLE_DRIVE_SCOPE}` }));
    fetcher.mockResolvedValueOnce(Response.json({ sub: subject, email: subject + "@example.test", email_verified: true }));
    return (await workspace.complete(state, proof, "provider-code"))!.connection;
  }

  it("leaves the owner's active Drive grant untouched when a disconnect cannot claim the lease", async () => {
    const { routes, workspace } = fixture();
    const account = await connectDrive(workspace, "first");
    const grant = () => db.googleWorkspaceStore!.getGrant(owner, "google_drive", account.id);
    const before = await grant();
    await db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() + interval '30 seconds' WHERE connection_id = $1", [account.id]);
    fetcher.mockClear();
    expect((await routes.request(`/${account.id}`, { method: "DELETE" })).status).toBe(503);
    expect(await db.getConnectedService(account.id)).toEqual(account);
    expect(await grant()).toEqual(before);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("stops advertising a fenced Drive account after a failed revoke and lets its owner retry", async () => {
    const { routes, workspace } = fixture();
    const first = await connectDrive(workspace, "first");
    const second = await connectDrive(workspace, "second");
    const remove = () => routes.request(`/${first.id}`, { method: "DELETE" });
    const status = () => routes.request(`/${first.id}/status`);
    fetcher.mockClear().mockResolvedValueOnce(Response.json({ error: "server_error" }, { status: 503 }));
    expect((await remove()).status).toBe(502);
    expect.soft(await (await status()).json()).toMatchObject({ id: first.id, status: "expired" });
    expect.soft(await (await routes.request("/")).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, status: "reconnect_required" }),
      expect.objectContaining({ id: second.id, status: "active" }),
    ]));
    expect.soft((await db.listConnectedServices(owner)).map(row => row.id)).toEqual([second.id]);
    const pending = await db.googleWorkspaceStore!.getGrant(owner, "google_drive", first.id);
    expect(pending?.revoking).toBe(true);
    const reconnect = (userId: string) => db.googleWorkspaceStore!.connect({
      owner: userId, service: "google_drive", subject: "first", email: "first@example.test", label: "Replacement",
      scopes: [GOOGLE_DRIVE_SCOPE], encrypt: () => "replacement",
    });
    await expect(reconnect(owner)).rejects.toThrow();
    await expect(reconnect(other)).rejects.toThrow();
    expect(await db.googleWorkspaceStore!.getGrant(owner, "google_drive", first.id)).toEqual(pending);
    expect(await db.listConnectedServices(other)).toEqual([]);
    await expect(workspace.execute(owner, first, { actionId: "list_files" })).rejects.toMatchObject({ code: "consent_required" });
    expect((await remove()).status).toBe(503);
    activeUser = other;
    expect((await status()).status).toBe(403);
    expect((await remove()).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(1);

    activeUser = owner;
    await db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until = now() - interval '1 second' WHERE connection_id = $1", [first.id]);
    fetcher.mockResolvedValueOnce(new Response(null));
    expect((await remove()).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await db.getConnectedService(first.id)).toBeNull();
    expect(await (await routes.request("/")).json()).toMatchObject([{ id: second.id, status: "active" }]);
  });

  it("never redirects a saved Drive label when the first of two accounts expires", async () => {
    const { routes, workspace } = fixture();
    const connect = (subject: string) => connectDrive(workspace, subject);
    const request = (write: boolean, connectionId?: string) => routes.request(write ? "/call" : "/read-call", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        service: "google_drive", label: "Work", connectionId, action: write ? "share_file" : "list_files",
        params: write ? { fileId: "doc", email: "recipient@example.test", role: "reader" } : {},
      }),
    });
    const first = await connect("first");
    const second = await connect("second");
    expect((await request(false)).status).toBe(409);
    fetcher.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
    expect((await routes.request(`/${first.id}/refresh`, { method: "POST" })).status).toBe(409);
    expect((await db.listConnectedServices(owner)).map(row => row.id)).toEqual([second.id]);
    fetcher.mockClear().mockImplementation(async () => Response.json({ files: [] }));
    expect.soft((await request(false)).status).toBe(409);
    expect.soft((await request(true)).status).toBe(409);
    expect((await request(false, first.id)).ok).toBe(false);
    expect.soft(fetcher.mock.calls.length).toBe(0);
    expect.soft(await (await routes.request("/")).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, status: "reconnect_required" }),
      expect.objectContaining({ id: second.id, status: "active" }),
    ]));
    expect((await request(false, second.id)).status).toBe(200);
    expect((await connect("first")).id).toBe(first.id);
  });

  it("keeps a saved Drive label ambiguous when retiring one of its accounts", async () => {
    await db.updatePipedreamExternalId(owner, "drive-owner");
    const old = await db.connectService({ userId: owner, service: "google_drive", pipedreamAccountId: "apn_previous",
      accountLabel: "Work", accountEmail: "previous@example.test", scopes: [] });
    let retire = false;
    const proxyGet = vi.fn(async () => ({ files: [] }));
    const legacy = { proxyGet, listAccounts: vi.fn(async () => []), getAppInfo: vi.fn(async () => null) } as unknown as PipedreamConnectClient;
    const { routes, workspace } = fixture({ legacy, retire: () => retire });
    const state = new URL(await workspace.start(owner, "google_drive", "Work")).searchParams.get("state")!;
    const { proof } = await workspace.authorize(owner, state);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "drive-token", refresh_token: "refresh-token",
      expires_in: 3600, token_type: "Bearer", scope: `openid email ${GOOGLE_DRIVE_SCOPE}` }));
    fetcher.mockResolvedValueOnce(Response.json({ sub: "provider-account", email: "current@example.test", email_verified: true }));
    const { connection } = (await workspace.complete(state, proof, "provider-code"))!;
    fetcher.mockClear().mockImplementation(async () => Response.json({ files: [] }));
    const list = (connectionId?: string) => routes.request("/read-call", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "google_drive", action: "list_files", params: {}, label: "Work", connectionId }),
    });
    expect((await list()).status).toBe(409);
    const share = (connectionId: string) => routes.request("/call", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "google_drive", action: "share_file", label: "Work", connectionId,
        params: { fileId: "doc", email: "recipient@example.test", role: "reader" } }),
    });
    expect.soft((await list(connection.id)).status, "pinned /read-call").toBe(200);
    expect.soft((await share(connection.id)).status, "pinned /call").toBe(200);
    expect.soft(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization")))
      .toEqual(["Bearer drive-token", "Bearer drive-token"]);
    expect(proxyGet).not.toHaveBeenCalled();
    fetcher.mockClear();
    enabled = false;
    expect.soft((await list()).status, "rollback ambiguous label").toBe(409);
    expect.soft((await list(old.id)).status, "rollback legacy").toBe(200);
    expect.soft((await list(connection.id)).ok, "rollback Matrix").toBe(false);
    expect.soft((await share(connection.id)).ok, "rollback write").toBe(false);
    expect.soft(proxyGet).toHaveBeenCalledTimes(1);
    const implicit = await routes.request("/call", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "google_drive", action: "list_files", params: {} }),
    });
    expect.soft(implicit.status, "implicit rollback uses the remaining legacy account").toBe(200);
    expect.soft(proxyGet).toHaveBeenCalledTimes(2);
    expect(fetcher).not.toHaveBeenCalled();
    enabled = true;
    retire = true;
    expect((await list(old.id)).status).toBe(409);
    const blocked = await list();
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: "Integration account label is ambiguous" });
    expect(fetcher).not.toHaveBeenCalled();
    expect((await list(connection.id)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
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

describe("Direct Google Drive actions", () => {
  const grant = { accessToken: "owned-drive-token", scopes: [GOOGLE_DRIVE_SCOPE] };

  it("preserves the reviewed file search and sends only the selected grant to Google", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ files: [{ id: "file_123" }] }));
    const call = createGoogleDriveAction({ fetcher });
    await expect(call(grant, { actionId: "list_files", params: { query: "today'", maxResults: 3 } })).resolves
      .toEqual({ data: { files: [{ id: "file_123" }] } });

    const [url, init] = fetcher.mock.calls[0]!;
    const target = new URL(String(url));
    expect(target.origin + target.pathname).toBe("https://www.googleapis.com/drive/v3/files");
    expect(target.searchParams.get("q")).toBe("trashed = false and name contains 'today\\''");
    expect(target.searchParams.get("pageSize")).toBe("3");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer owned-drive-token");
    expect(init).toMatchObject({ method: "GET", redirect: "error", signal: expect.any(AbortSignal) });
  });

  it("keeps content reads bounded and uses the existing raw Drive file shape", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("# Direct text", {
      headers: { "content-type": "text/markdown" },
    })).mockResolvedValueOnce(new Response("x", {
      headers: { "content-type": "text/markdown", "content-length": String(512 * 1024 + 1) },
    }));
    const call = createGoogleDriveAction({ fetcher });
    const input = { actionId: "read_file", params: { fileId: "file_123", mimeType: "text/markdown" } };
    await expect(call(grant, input)).resolves.toEqual({ data: { fileId: "file_123", mimeType: "text/markdown", content: "# Direct text", bytes: 13 } });
    await expect(call(grant, input)).rejects.toMatchObject({ code: "file_too_large" });
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://www.googleapis.com/drive/v3/files/file_123?alt=media&supportsAllDrives=true");
  });

  it.each(["owner", "owner ", "admin"])("rejects role %j before approving or sending a Drive share", async role => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "permission_123" }));
    const beforeSend = vi.fn(async () => undefined);
    const call = createGoogleDriveAction({ fetcher });
    await expect(call(grant, { actionId: "share_file", beforeSend,
      params: { fileId: "file_123", email: "member@example.com", role },
    })).rejects.toThrow();
    expect(beforeSend).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("shares a file on a shared drive without notifying the recipient or escalating their role", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "permission_123" }));
    const call = createGoogleDriveAction({ fetcher });
    await call(grant, { actionId: "share_file", params: { fileId: "file_123", email: "member@example.com" } });

    const [url, init] = fetcher.mock.calls[0]!;
    const target = new URL(String(url));
    expect(target.pathname).toBe("/drive/v3/files/file_123/permissions");
    expect(target.searchParams.get("supportsAllDrives")).toBe("true");
    expect(target.searchParams.get("sendNotificationEmail")).toBe("false");
    expect(JSON.parse(String(init?.body))).toEqual({ type: "user", role: "reader", emailAddress: "member@example.com" });
  });

  it.each([
    ["reader", "reader"], ["commenter", "commenter"], ["writer", "writer"],
    ["fileOrganizer", "fileOrganizer"], ["organizer", "organizer"], ["", "reader"], [null, "reader"],
  ])("shares with role %j as %s", async (role, expected) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "permission_123" }));
    const call = createGoogleDriveAction({ fetcher });
    await call(grant, { actionId: "share_file", params: { fileId: "file_123", email: "member@example.com", role } });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body)).role).toBe(expected);
  });

  it("waits for the provider outcome after an approved write reaches Drive", async () => {
    const caller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      caller.abort();
      expect(init?.signal?.aborted).toBe(false);
      return Response.json({ id: "permission_123" });
    });
    const call = createGoogleDriveAction({ fetcher });
    await expect(call(grant, { actionId: "share_file", signal: caller.signal,
      params: { fileId: "file_123", email: "member@example.com", role: "reader" },
    })).resolves.toEqual({ data: { id: "permission_123" } });
  });

  it("checks write admission before dispatch and preserves multipart upload framing", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "uploaded" }));
    const call = createGoogleDriveAction({ fetcher });
    const upload = { actionId: "upload_file", params: { name: "Notes.md", content: "# Notes", mimeType: "text/markdown", folderId: "folder_123" } };
    await expect(call(grant, { ...upload, beforeSend: async () => { throw new Error("denied"); } })).rejects.toThrow("denied");
    expect(fetcher).not.toHaveBeenCalled();
    await expect(call(grant, upload)).resolves.toEqual({ data: { id: "uploaded" } });

    const [url, init] = fetcher.mock.calls[0]!;
    const target = new URL(String(url));
    expect(target.pathname).toBe("/upload/drive/v3/files");
    expect(target.searchParams.get("uploadType")).toBe("multipart");
    expect(new Headers(init?.headers).get("content-type")).toMatch(/^multipart\/related; boundary=matrix_[0-9a-f]+$/);
    expect(init?.body).toContain('{"name":"Notes.md","parents":["folder_123"]}');
    expect(init?.body).toContain("\r\n\r\n# Notes\r\n");
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("Google Workspace provider OAuth", () => {
  const drive = "https://www.googleapis.com/auth/drive";
  const options = { clientId: "123-test.apps.googleusercontent.com", clientSecret: "fixture-secret",
    redirectUri: `https://app.example.test${GOOGLE_WORKSPACE_CALLBACK}`, scopes: [drive], now: () => 10_000 };
  const token = { access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600,
    token_type: "Bearer", scope: `openid https://www.googleapis.com/auth/userinfo.email ${drive}` };

  it("requests PKCE and offline access, and binds the grant to the provider-verified Google subject", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(token)).mockResolvedValueOnce(Response.json({
      sub: "provider-account-123", email: "OWNER@example.test", email_verified: true,
    }));
    const oauth = createGoogleWorkspaceOAuth({ ...options, fetcher });
    const authorize = new URL(oauth.authorize("s".repeat(43), "v".repeat(43)));
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("access_type")).toBe("offline");
    expect(authorize.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", drive]);
    const result = await oauth.exchange("authorization-code", "v".repeat(43));
    expect(result).toEqual({ subject: "provider-account-123", email: "owner@example.test", credentials: {
      clientId: options.clientId, accessToken: "access-token", refreshToken: "refresh-token", expiresAt: 3_610_000, scopes: [drive],
    } });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(new URLSearchParams(String(init?.body)).get("code_verifier")).toBe("v".repeat(43));
    expect(init).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    const [profileUrl, profile] = fetcher.mock.calls[1]!;
    expect(profileUrl).toBe("https://openidconnect.googleapis.com/v1/userinfo");
    expect(new Headers(profile?.headers).get("authorization")).toBe("Bearer access-token");
  });

  it("rejects insufficient consent before collecting provider data", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...token, scope: "openid email" }));
    const oauth = createGoogleWorkspaceOAuth({ ...options, fetcher });
    await expect(oauth.exchange("authorization-code", "v".repeat(43))).rejects.toMatchObject({ code: "consent_required" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("retains the refresh credential and distinguishes confirmed revocation from transient failure", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ access_token: "new-token", expires_in: 90, token_type: "bearer" }))
      .mockResolvedValueOnce(Response.json({ error: "server_error" }, { status: 503 }))
      .mockResolvedValueOnce(new Response(null));
    const oauth = createGoogleWorkspaceOAuth({ ...options, fetcher });
    const credentials = { clientId: options.clientId, accessToken: "old-token", refreshToken: "refresh-token", expiresAt: 0, scopes: [drive] };
    await expect(oauth.refresh(credentials)).resolves.toEqual({ ...credentials, accessToken: "new-token", expiresAt: 100_000 });
    await expect(oauth.revoke(credentials)).rejects.toMatchObject({ code: "unavailable" });
    await expect(oauth.revoke(credentials)).resolves.toBeUndefined();
    expect(fetcher.mock.calls[2]![0]).toBe("https://oauth2.googleapis.com/revoke");
    expect(new URLSearchParams(String(fetcher.mock.calls[2]![1]?.body)).get("token")).toBe("refresh-token");
  });
});
