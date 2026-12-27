import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINEAR_AUTHORIZE_PATH, LINEAR_CALLBACK_PATH, isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createCoreConnectedApps } from "../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createGoogleWorkspaceRuntime } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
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

  function fixture(pipedream?: PipedreamConnectClient, clientId = "fixture-client", clientSecret = "fixture-secret") {
    const runtime = createGoogleWorkspaceRuntime({ store: db.googleWorkspaceStore!, linearEncryptionKey: Buffer.alloc(32, 54),
      browserOrigin: origin, isEnabled: async (_id, service) => enabled && service === "linear",
      isLegacyRetired: async (id, service) => retired && id === owner && service === "linear",
      providers: { linear: { oauth: createLinearOAuth({ clientId, clientSecret,
        redirectUri: origin + LINEAR_CALLBACK_PATH, fetcher }), action: createLinearAction({ fetcher }) } },
    });
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor, googleWorkspace: runtime, pipedream });
    const send = (path: string, method: string, data?: unknown) => routes.request(path, { method,
      ...(data ? { headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {}),
    });
    return { routes, send, runtime };
  }

  async function connect({ routes, send }: ReturnType<typeof fixture>, verifyOwner = false, workspace = "workspace",
    redirectUri?: string, grant = { access_token: "owned-token", refresh_token: "refresh-token" }) {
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
    fetcher.mockResolvedValueOnce(Response.json({ ...grant, expires_in: 86_400,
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

  function reconnect(platform: ReturnType<typeof fixture>, access: string, refresh: string) {
    return connect(platform, false, "workspace", undefined, { access_token: access, refresh_token: refresh });
  }

  function liveRefreshTokens(...tokens: string[]) {
    const grants = new Set(tokens);
    fetcher.mockImplementation(async (url, options) => {
      expect(String(url)).toBe("https://api.linear.app/oauth/revoke");
      const form = new URLSearchParams(String(options?.body));
      expect(form.get("token_type_hint")).toBe("refresh_token");
      const token = form.get("token");
      return new Response(null, { status: token && grants.delete(token) ? 200 : 400 });
    });
    return grants;
  }

  async function attemptConsent(platform: ReturnType<typeof fixture>, requester = owner) {
    const pending = new URL(await platform.runtime.start(requester, "linear", fixtureLabel));
    const page = await platform.routes.request(pending.pathname.slice(prefix.length) + pending.search);
    const cookie = page.headers.get("set-cookie")!.split(";", 1)[0]!;
    return platform.routes.request(LINEAR_CALLBACK_PATH.slice(prefix.length) + pending.search + "&code=fixture", { headers: { cookie } });
  }

  it.each(["identity", "disabled", "expired", "scope", "same-refresh", "same-access"] as const)(
    "retires an issued grant without damaging the saved connection when reconnect fails at %s", async failure => {
      const platform = fixture();
      const saved = await connect(platform);
      const issued = failure === "same-refresh" ? "refresh-token" : "new-refresh";
      const grants = liveRefreshTokens("refresh-token", issued);
      fetcher.mockResolvedValueOnce(Response.json({
        access_token: failure === "same-access" ? "owned-token" : "new-access",
        refresh_token: issued, expires_in: 86400, token_type: "Bearer",
        scope: failure === "scope" ? ["read", "read"] : "read write",
      }));
      if (failure !== "scope") fetcher.mockImplementationOnce(async () => {
        if (failure === "disabled") enabled = false;
        if (failure === "expired") await db.raw(
          "UPDATE matrix_linear_exchange_leases SET expires_at=clock_timestamp() WHERE user_id=$1", [owner]);
        return failure === "disabled" || failure === "expired" ? Response.json(accountResponse) : new Response(null, { status: 503 });
      });
      expect((await attemptConsent(platform)).status).toBe(502);
      enabled = true;
      if (failure.startsWith("same")) expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/revoke"))).toHaveLength(0);
      expect(grants.has("refresh-token")).toBe(true);
      expect(grants.size).toBe(failure === "same-access" ? 2 : 1);
      const restarted = fixture();
      fetcher.mockResolvedValueOnce(Response.json(issueResponse));
      expect((await restarted.send("/read-call", "POST", {
        service: "linear", action: "list_issues", label: fixtureLabel, connectionId: saved.id,
      })).status).toBe(200);
      expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer owned-token");
      expect((await restarted.send("/" + saved.id, "DELETE")).status).toBe(200);
      expect(grants.size).toBe(0);
    });

  it("retains an encrypted first grant across an outage and refuses a new exchange until it can be revoked", async () => {
    const platform = fixture();
    const grants = liveRefreshTokens("abandoned-refresh");
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "abandoned-access", refresh_token: "abandoned-refresh",
      expires_in: 86400, token_type: "Bearer" }));
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await attemptConsent(platform)).status).toBe(502);
    expect(await db.listConnectedServices(owner)).toEqual([]);
    await db.googleWorkspaceStore!.migrate();
    const { rows } = await db.raw("SELECT * FROM matrix_linear_exchange_leases WHERE user_id=$1", [owner]);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/abandoned-/);
    const next = fixture();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(next.runtime.start(owner, "linear")).rejects.toThrow();
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/token"))).toHaveLength(1);
    expect(await next.runtime.start(other, "linear")).toContain(LINEAR_AUTHORIZE_PATH);
    expect(grants.size).toBe(1);
    expect(await next.runtime.start(owner, "linear")).toContain(LINEAR_AUTHORIZE_PATH);
    expect(grants.size).toBe(0);
    expect((await db.raw("SELECT 1 FROM matrix_linear_exchange_leases WHERE user_id=$1", [owner])).rows).toEqual([]);
  });

  it("retries a failed replacement cleanup before allowing the saved grant to disconnect", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const grants = liveRefreshTokens("refresh-token", "abandoned-refresh");
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "abandoned-access", refresh_token: "abandoned-refresh",
      expires_in: 86400, token_type: "Bearer", scope: "read write" }));
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await attemptConsent(platform)).status).toBe(502);
    expect(grants.size).toBe(2);
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await db.listConnectedServices(owner)).toMatchObject([{ id: saved.id, status: "active" }]);
    await expect(fixture().runtime.revoke(owner, "linear", saved.id)).rejects.toThrow();
    expect.soft(await (await platform.routes.request("/")).json()).toMatchObject([
      { id: saved.id, status: "reconnect_required" },
    ]);
    expect.soft(await db.listConnectedServices(owner)).toHaveLength(0);
    expect(grants.size).toBe(2);
    const calls = fetcher.mock.calls.length;
    for (const [path, action] of [["/read-call", "list_issues"], ["/call", "create_issue"]]) {
      const service = { service: "linear", action, label: fixtureLabel, connectionId: saved.id,
        params: action === "create_issue" ? { teamId: "team", title: "Blocked" } : {} };
      expect((await fixture().send(path!, "POST", service)).ok).toBe(false);
    }
    expect(fetcher.mock.calls).toHaveLength(calls);
    expect((await db.googleWorkspaceStore!.getGrant(owner, "linear", saved.id))?.revoking).toBe(true);
    expect(await fixture().runtime.revoke(owner, "linear", saved.id)).toBe(true);
    expect(grants.size).toBe(0);
  });

  it.each(["distinct", "shared-refresh", "identity-outage"] as const)(
    "keeps the original owner's grant intact during another owner's rejected exchange (%s)", async mode => {
      const platform = fixture();
      const saved = await connect(platform);
      const token = mode === "distinct" ? "other-refresh" : "refresh-token";
      const grants = liveRefreshTokens("refresh-token", token);
      actor = other;
      fetcher.mockResolvedValueOnce(Response.json({ access_token: "other-access", refresh_token: token,
        expires_in: 86400, token_type: "Bearer", scope: "read write" }));
      fetcher.mockResolvedValueOnce(mode === "identity-outage" ? new Response(null, { status: 503 }) : Response.json(accountResponse));
      expect((await attemptConsent(platform, other)).status).toBe(502);
      expect(await db.listConnectedServices(other)).toEqual([]);
      expect([...grants]).toEqual(["refresh-token"]);
      actor = owner;
      fetcher.mockResolvedValueOnce(Response.json(issueResponse));
      expect((await platform.send("/read-call", "POST", {
        service: "linear", action: "list_issues", label: fixtureLabel, connectionId: saved.id,
      })).status).toBe(200);
      expect((await platform.send("/" + saved.id, "DELETE")).status).toBe(200);
      expect(grants.size).toBe(0);
    });

  it("isolates an unreadable legacy Linear grant without risking another owner's grant or stopping Drive", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const [row] = (await db.raw("SELECT encrypted FROM matrix_google_workspace_credentials WHERE connection_id=$1", [saved.id])).rows;
    await db.raw("UPDATE matrix_google_workspace_credentials SET encrypted='invalid', linear_refs=NULL WHERE connection_id=$1", [saved.id]);
    const configured = await createConfiguredGoogleWorkspace({ db,
      googleDrive: { clientId: "123-test.apps.googleusercontent.com", clientSecret: "fixture", redirectUri: origin + GOOGLE_WORKSPACE_CALLBACK,
        encryptionKey: Buffer.alloc(32, 55).toString("base64") },
      linear: { clientId: "fixture-client", clientSecret: "fixture-secret", redirectUri: origin + LINEAR_CALLBACK_PATH,
        encryptionKey: Buffer.alloc(32, 54).toString("base64") },
      isEnabled: async () => true, admit: async (_, work) => work(),
    });
    try {
      expect(await configured.runtime.start(other, "google_drive")).toContain(origin);
      const grants = liveRefreshTokens("refresh-token");
      actor = other;
      fetcher.mockResolvedValueOnce(Response.json({ access_token: "new-access", refresh_token: "refresh-token",
        expires_in: 86400, token_type: "Bearer", scope: "read write" }));
      fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect((await attemptConsent(platform, other)).status).toBe(502);
      await expect(platform.runtime.recoverLinearIssue(other)).rejects.toThrow();
      expect(grants.size).toBe(1);
      await db.raw("UPDATE matrix_google_workspace_credentials SET encrypted=$1 WHERE connection_id=$2", [row!.encrypted, saved.id]);
      await configured.runtime.indexEarlierLinearGrants();
      await platform.runtime.recoverLinearIssue(other);
      expect(grants.size).toBe(1);
      expect(await platform.runtime.revoke(owner, "linear", saved.id)).toBe(true);
      expect(grants.size).toBe(0);
    } finally { await configured.close(); }
  });

  it("rebuilds stale grant references after a rollback rotates a refresh token", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const refs = async () => (await db.raw(
      "SELECT linear_refs AS markers FROM matrix_google_workspace_credentials WHERE connection_id=$1", [saved.id])).rows[0]!.markers;
    const prior = await refs();
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh",
      expires_in: 86400, token_type: "Bearer", scope: "read write" }));
    await platform.runtime.refresh(owner, "linear", saved.id);
    const rotated = await refs();
    expect(rotated).not.toEqual(prior);
    expect(JSON.stringify(rotated)).not.toContain("rotated-");
    // Earlier code rotated the encrypted credential and revision together but left the old references untouched.
    await db.raw("UPDATE matrix_google_workspace_credentials SET linear_refs=$1::text[] WHERE connection_id=$2", [prior, saved.id]);
    await fixture().runtime.indexEarlierLinearGrants();
    await fixture().runtime.indexEarlierLinearGrants();
    expect(await refs()).toEqual(rotated);
    const grants = liveRefreshTokens("rotated-refresh");
    actor = other;
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "new-access", refresh_token: "rotated-refresh",
      expires_in: 86400, token_type: "Bearer", scope: "read write" }));
    fetcher.mockResolvedValueOnce(Response.json(accountResponse));
    expect((await attemptConsent(fixture(), other)).status).toBe(502);
    expect(grants.size).toBe(1);
    expect(await platform.runtime.revoke(owner, "linear", saved.id)).toBe(true);
    expect(grants.size).toBe(0);
  });

  it("stops reporting a Linear grant as active when a provider outage interrupts disconnect", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    fetcher.mockClear().mockResolvedValueOnce(new Response(null, { status: 503 }));
    const remove = () => platform.send("/" + saved.id, "DELETE");
    expect((await remove()).status).toBe(502);
    expect.soft(await (await platform.routes.request("/")).json()).toMatchObject([
      { id: saved.id, status: "reconnect_required" },
    ]);
    expect.soft((await db.listConnectedServices(owner)).length).toBe(0);
    expect((await remove()).status).toBe(503);
    expect(fetcher).toHaveBeenCalledOnce();

    await db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until=clock_timestamp() WHERE connection_id=$1", [saved.id]);
    fetcher.mockResolvedValueOnce(new Response(null));
    expect((await remove()).status).toBe(200);
    expect(await db.getConnectedService(saved.id)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retires the replaced Linear grant and disconnects the new grant without losing the saved account", async () => {
    const platform = fixture();
    const grants = new Map([["refresh-token", "owned-token"], ["next-refresh", "next-access"]]);
    fetcher.mockImplementation(async (url, options) => {
      if (String(url) === "https://api.linear.app/oauth/revoke") {
        const form = new URLSearchParams(String(options?.body));
        expect(form.get("token_type_hint")).toBe("refresh_token");
        return new Response(null, { status: grants.delete(form.get("token")!) ? 200 : 400 });
      }
      const access = new Headers(options?.headers).get("authorization");
      return Array.from(grants.values()).some(token => access === `Bearer ${token}`)
        ? Response.json(issueResponse) : new Response(null, { status: 401 });
    });
    const first = await connect(platform);
    const second = await reconnect(platform, "next-access", "next-refresh");
    expect(second.id).toBe(first.id);
    expect([...grants.keys()]).toEqual(["next-refresh"]);
    const saved = { service: "linear", action: "list_issues", label: fixtureLabel, connectionId: first.id };
    expect((await platform.send("/read-call", "POST", saved)).status).toBe(200);
    expect((await platform.send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
    expect((await platform.send("/read-call", "POST", saved)).ok).toBe(false);
  });

  it("keeps the replacement usable through a cleanup outage and retries the earlier grant on disconnect after rotation", async () => {
    const platform = fixture();
    const first = await connect(platform);
    const grants = new Set(["refresh-token", "next-refresh"]);
    let outage = true;
    fetcher.mockImplementation(async (url, options) => {
      const form = new URLSearchParams(String(options?.body));
      if (String(url) === "https://api.linear.app/oauth/revoke") {
        if (outage) return new Response(null, { status: 503 });
        return new Response(null, { status: grants.delete(form.get("token")!) ? 200 : 400 });
      }
      if (String(url) === "https://api.linear.app/oauth/token") {
        expect(form.get("grant_type")).toBe("refresh_token");
        expect(grants.delete(form.get("refresh_token")!)).toBe(true);
        grants.add("rotated");
        return Response.json({ access_token: "rotated-access", refresh_token: "rotated", expires_in: 86_400,
          token_type: "Bearer", scope: "read write" });
      }
      expect(new Headers(options?.headers).get("authorization")).toBe("Bearer next-access");
      return Response.json(issueResponse);
    });
    const second = await reconnect(platform, "next-access", "next-refresh");
    expect(second.id).toBe(first.id);
    const saved = { service: "linear", action: "list_issues", label: fixtureLabel, connectionId: first.id };
    expect((await platform.send("/read-call", "POST", saved)).status).toBe(200);
    await platform.runtime.refresh(owner, "linear", first.id);
    expect([...grants]).toEqual(["refresh-token", "rotated"]);
    outage = false;
    // An independent runtime after a restart cannot rely on process memory.
    expect((await fixture().send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect([...grants]).toEqual([]);
  });

  it("keeps the account fenced and retryable when a pending revocation fails during disconnect", async () => {
    const platform = fixture();
    const first = await connect(platform);
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    await reconnect(platform, "second", "next-refresh");
    expect(await db.listConnectedServices(owner)).toMatchObject([{ id: first.id, status: "active" }]);
    expect((await platform.send(`/${first.id}`, "DELETE")).status).toBe(502);
    expect.soft(await (await platform.routes.request("/")).json()).toMatchObject([
      { id: first.id, status: "reconnect_required" },
    ]);
    expect.soft(await db.listConnectedServices(owner)).toHaveLength(0);
    const saved = { service: "linear", action: "list_issues", label: fixtureLabel, connectionId: first.id };
    const calls = fetcher.mock.calls.length;
    expect((await platform.send("/read-call", "POST", saved)).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(calls);
    const grants = liveRefreshTokens("refresh-token", "next-refresh");
    expect((await platform.send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });

  it("defers a distinct refresh grant sharing the active access token until explicit removal", async () => {
    const platform = fixture();
    const first = await connect(platform);
    const grants = liveRefreshTokens("refresh-token", "next-refresh");
    await reconnect(platform, "owned-token", "next-refresh");
    expect(grants.size).toBe(2);
    expect((await platform.send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });

  it("retries several interrupted replacements without revoking a reissued refresh token twice", async () => {
    const platform = fixture();
    const first = await connect(platform);
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    await reconnect(platform, "second", "next-refresh");
    await reconnect(platform, "third", "next-refresh");
    // A new migration pass must not drop the backlog during a rolling restart.
    await db.googleWorkspaceStore!.migrate();
    await db.googleWorkspaceStore!.migrate();
    const grants = liveRefreshTokens("refresh-token", "next-refresh", "final-refresh");
    const restarted = fixture();
    await reconnect(restarted, "final", "final-refresh");
    expect([...grants]).toEqual(["final-refresh"]);
    expect((await restarted.send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });

  it("does not retire a reused refresh grant or a grant on a cancelled consent", async () => {
    const platform = fixture();
    const first = await connect(platform);
    const grants = liveRefreshTokens("refresh-token");
    const state = new URL(await platform.runtime.start(owner, "linear")).searchParams.get("state")!;
    const consent = await platform.runtime.authorize(owner, state, "linear");
    await expect(platform.runtime.complete(state, consent.proof, undefined, undefined, "linear")).resolves.toBeNull();
    expect((await reconnect(platform, "reissued-access", "refresh-token")).id).toBe(first.id);
    expect(grants.size).toBe(1);
    fetcher.mockResolvedValueOnce(Response.json(issueResponse));
    expect((await platform.send("/read-call", "POST", {
      service: "linear", action: "list_issues", label: fixtureLabel, connectionId: first.id,
    })).status).toBe(200);
    expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get("authorization")).toBe("Bearer reissued-access");
    expect((await platform.send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });

  async function expectBlockedBeforeExchange(runtime: ReturnType<typeof fixture>["runtime"]) {
    const state = new URL(await runtime.start(owner, "linear")).searchParams.get("state")!;
    const { proof } = await runtime.authorize(owner, state, "linear");
    const calls = fetcher.mock.calls.length;
    await fetcher.withImplementation(async url => String(url).endsWith("/oauth/token")
      ? Response.json({ access_token: "untracked", refresh_token: "untracked-refresh", expires_in: 86_400,
        token_type: "Bearer", scope: "read write" })
      : Response.json(accountResponse), async () => {
      await expect(runtime.complete(state, proof, "valid-code", undefined, "linear")).rejects.toThrow();
    });
    expect(fetcher).toHaveBeenCalledTimes(calls);
  }

  it("does not issue a grant beyond the encrypted backlog and disconnects every committed grant", async () => {
    const platform = fixture();
    const account = await connect(platform);
    const tokens = ["refresh-token"];
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    for (let n = 1; n <= 8; n++) {
      tokens.push("grant-" + n);
      await reconnect(platform, "access-" + n, "grant-" + n);
    }
    const { rows } = await db.raw("SELECT linear_pending_revocations AS pending FROM matrix_google_workspace_credentials WHERE connection_id=$1", [account.id]);
    expect(rows[0]!.pending).toHaveLength(8);
    for (const token of tokens) expect(JSON.stringify(rows)).not.toContain(token);
    await expectBlockedBeforeExchange(fixture().runtime);
    const grants = liveRefreshTokens(...tokens);
    expect((await platform.send(`/${account.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });

  it("requires disconnection under the original OAuth client before switching clients", async () => {
    const original = fixture();
    const account = await connect(original);
    const changed = fixture(undefined, "replacement-client");
    await expectBlockedBeforeExchange(changed.runtime);
    const grants = liveRefreshTokens("refresh-token");
    expect((await original.send(`/${account.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
    expect((await connect(changed)).id).not.toBe(account.id);
  });

  it("fences competing callbacks and mutations while Linear identifies the workspace, then releases failed exchanges", async () => {
    const platform = fixture();
    const first = await connect(platform);
    const state = new URL(await platform.runtime.start(owner, "linear")).searchParams.get("state")!;
    const { proof } = await platform.runtime.authorize(owner, state, "linear");
    const entered = Promise.withResolvers<void>();
    const token = Promise.withResolvers<Response>();
    fetcher.mockImplementationOnce(async () => { entered.resolve(); return token.promise; });
    const pending = platform.runtime.complete(state, proof, "code", undefined, "linear");
    await entered.promise;
    try {
      const competing = fixture();
      await expectBlockedBeforeExchange(competing.runtime);
      await expect(competing.runtime.refresh(owner, "linear", first.id)).rejects.toMatchObject({ code: "unavailable" });
      await expect(competing.runtime.revoke(owner, "linear", first.id)).resolves.toBe(false);
      fetcher.mockResolvedValueOnce(Response.json(issueResponse));
      const read = { service: "linear", action: "list_issues", label: fixtureLabel, connectionId: first.id };
      expect((await competing.send("/read-call", "POST", read)).status).toBe(200);
    } finally {
      token.resolve(new Response(null, { status: 503 }));
      await expect(pending).rejects.toThrow();
    }
    const grants = liveRefreshTokens("refresh-token", "next-refresh");
    expect((await reconnect(fixture(), "second", "next-refresh")).id).toBe(first.id);
    expect([...grants]).toEqual(["next-refresh"]);
  });

  it("reclaims abandoned exchanges without a late callback clearing the next lease", async () => {
    const store = db.googleWorkspaceStore!;
    const stale = await store.reserveLinearExchange(owner, () => true);
    await db.raw("UPDATE matrix_linear_exchange_leases SET expires_at=clock_timestamp() WHERE user_id=$1", [owner]);
    const current = await store.reserveLinearExchange(owner, () => true);
    await store.cancelLinearExchange(owner, stale);
    await expectBlockedBeforeExchange(fixture().runtime);
    await store.cancelLinearExchange(owner, current);
    expect((await connect(fixture())).user_id).toBe(owner);
  });

  it("fences competing refresh and disconnect while the previous Linear grant is being retired", async () => {
    const platform = fixture();
    const first = await connect(platform);
    const entered = Promise.withResolvers<void>();
    const retired = Promise.withResolvers<Response>();
    fetcher.mockImplementation(async (url, options) => {
      expect(String(url)).toBe("https://api.linear.app/oauth/revoke");
      expect(new URLSearchParams(String(options?.body)).get("token")).toBe("refresh-token");
      entered.resolve();
      return retired.promise;
    });
    const pending = reconnect(platform, "second", "next-refresh");
    await entered.promise;
    try {
      const competing = fixture();
      await expectBlockedBeforeExchange(competing.runtime);
      await expect(competing.runtime.refresh(owner, "linear", first.id)).rejects.toMatchObject({ code: "unavailable" });
      expect((await competing.send(`/${first.id}`, "DELETE")).status).toBe(503);
      await expect(competing.runtime.revoke(other, "linear", first.id)).resolves.toBe(false);
    } finally {
      retired.resolve(new Response(null));
    }
    expect((await pending).id).toBe(first.id);
    const grants = liveRefreshTokens("next-refresh");
    expect((await platform.send(`/${first.id}`, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });


  it.each(["scope", "expiry", "commit", "reused-access", "reused-refresh"] as const)(
    "keeps the returned grant for disconnect if rotation fails at %s", async failure => {
      const platform = fixture();
      const saved = await connect(platform);
      const refresh = failure === "reused-refresh" ? "refresh-token" : "rotated-refresh";
      const grants = liveRefreshTokens(refresh);
      fetcher.mockResolvedValueOnce(Response.json({
        access_token: failure === "reused-access" ? "owned-token" : "rotated-access", refresh_token: refresh,
        expires_in: failure === "expiry" ? undefined : 86400, token_type: "Bearer",
        scope: failure === "commit" || failure === "expiry" ? "read" : [],
      }));
      if (failure === "commit") vi.spyOn(db.googleWorkspaceStore!, "refresh").mockRejectedValueOnce(new Error("Unavailable"));
      await expect(platform.runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
      const restarted = fixture();
      expect(await db.getConnectedService(saved.id)).toMatchObject({ status: "expired", scopes: [] });
      const { rows } = await db.raw("SELECT * FROM matrix_google_workspace_credentials WHERE connection_id=$1", [saved.id]);
      expect(JSON.stringify(rows)).not.toMatch(/rotated-|refresh-token|owned-token/);
      const calls = fetcher.mock.calls.length;
      await expect(restarted.runtime.execute(owner, saved, { actionId: "viewer" })).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(calls);
      expect((await restarted.send("/" + saved.id, "DELETE")).status).toBe(200);
      expect(grants.size).toBe(0);
    });

  it("retires a failed rotation on reconnect and preserves the replacement across a lost commit acknowledgement", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const grants = liveRefreshTokens("rotated-refresh", "replacement-refresh");
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh",
      token_type: "Bearer", expires_in: 86400, scope: [] }));
    await expect(platform.runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    const replacement = await reconnect(fixture(), "replacement-access", "replacement-refresh");
    expect(replacement.id).toBe(saved.id);
    expect([...grants]).toEqual(["replacement-refresh"]);
    const store = db.googleWorkspaceStore!;
    const save = store.refresh.bind(store);
    vi.spyOn(store, "refresh").mockImplementationOnce(async (...args) => {
      await save(...args);
      throw new Error("Acknowledgement unavailable");
    });
    grants.delete("replacement-refresh");
    grants.add("latest-refresh");
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "latest-access", refresh_token: "latest-refresh",
      token_type: "Bearer", expires_in: 86400, scope: "read" }));
    await expect(platform.runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    expect(await db.getConnectedService(saved.id)).toMatchObject({ status: "active", scopes: ["read"] });
    expect((await fixture().send("/" + saved.id, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });

  it.each(["once", "persistent"] as const)("handles %s receipt storage failure without a second rotation", async failure => {
    const platform = fixture();
    const saved = await connect(platform);
    const grants = liveRefreshTokens("rotated-refresh");
    await db.raw("CREATE SEQUENCE rotation_write_attempt", []);
    await db.raw(`CREATE FUNCTION reject_rotation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.encrypted IS DISTINCT FROM OLD.encrypted AND nextval('rotation_write_attempt') <= ${failure === "once" ? 1 : 10}
        THEN RAISE EXCEPTION 'Fixture storage unavailable'; END IF;
        RETURN NEW;
      END $$`, []);
    await db.raw(`CREATE TRIGGER rotation_storage BEFORE UPDATE ON matrix_google_workspace_credentials
      FOR EACH ROW EXECUTE FUNCTION reject_rotation()`, []);
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh",
      token_type: "Bearer", expires_in: 86400, scope: "read" }));
    const result = platform.runtime.refresh(owner, "linear", saved.id);
    if (failure === "once") {
      await result;
      expect(await db.getConnectedService(saved.id)).toMatchObject({ status: "active", scopes: ["read"] });
      expect((await fixture().send("/" + saved.id, "DELETE")).status).toBe(200);
      expect(grants.size).toBe(0);
    } else {
      await expect(result).rejects.toThrow();
      await db.raw("UPDATE matrix_google_workspace_credentials SET refresh_lease_until=clock_timestamp() WHERE connection_id=$1", [saved.id]);
      await db.googleWorkspaceStore!.migrate();
      const restarted = fixture();
      await restarted.runtime.indexEarlierLinearGrants();
      const calls = fetcher.mock.calls.length;
      await expect(restarted.runtime.execute(owner, saved, { actionId: "viewer" })).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(calls);
      expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/oauth/token"))).toHaveLength(2);
      await db.raw("DROP TRIGGER rotation_storage ON matrix_google_workspace_credentials", []);
      fetcher.mockImplementationOnce(async (_, init) => {
        expect(new URLSearchParams(String(init?.body)).get("refresh_token")).toBe("refresh-token");
        return Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh",
          token_type: "Bearer", expires_in: 86400, scope: "read" });
      });
      expect((await restarted.send("/" + saved.id + "/refresh", "POST")).status).toBe(200);
      expect(await db.getConnectedService(saved.id)).toMatchObject({ status: "active", scopes: ["read"] });
      expect((await restarted.send("/" + saved.id, "DELETE")).status).toBe(200);
      expect(grants.size).toBe(0);
    }
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/oauth/token"))).toHaveLength(failure === "once" ? 2 : 3);
  });

  it("leaves a rejected refresh retryable for owner cleanup without inventing a grant", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const grants = liveRefreshTokens("refresh-token");
    fetcher.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(platform.runtime.refresh(owner, "linear", saved.id)).rejects.toMatchObject({ code: "consent_required" });
    expect((await db.getConnectedService(saved.id))?.status).toBe("expired");
    expect((await fixture().send("/" + saved.id, "DELETE")).status).toBe(200);
    expect(grants.size).toBe(0);
  });

  it.each([400, 401, 429])("releases a rejected %i refresh and retries only after the caller fixes it", async status => {
    const saved = await connect(fixture());
    const seen: string[] = [];
    fetcher.mockImplementation(async (_, init) => {
      const form = new URLSearchParams(String(init?.body));
      seen.push(form.get("client_secret")!);
      expect(form.get("refresh_token")).toBe("refresh-token");
      return form.get("client_secret") === "wrong"
        ? Response.json({ error: status === 429 ? "rate_limited" : "invalid_client" }, { status })
        : Response.json({ access_token: "new", refresh_token: "next", expires_in: 3600, token_type: "Bearer" });
    });
    await expect(fixture(undefined, undefined, "wrong").runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    expect(seen).toEqual(["wrong"]);
    await fixture().runtime.refresh(owner, "linear", saved.id);
    expect(seen).toEqual(["wrong", "fixture-secret"]);
    const live = liveRefreshTokens("next");
    expect(await fixture().runtime.revoke(owner, "linear", saved.id)).toBe(true);
    expect(live.size).toBe(0);
  });

  it("recovers a lost 504 reply with the original token and disconnects the replacement", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const live = liveRefreshTokens("replacement");
    const submitted: string[] = [];
    for (const response of [new Response(null, { status: 504 }), Response.json({
      access_token: "recovered", refresh_token: "replacement", token_type: "Bearer", expires_in: 86400, scope: "read",
    })]) fetcher.mockImplementationOnce(async (_, init) => {
      submitted.push(new URLSearchParams(String(init?.body)).get("refresh_token")!);
      return response;
    });
    await platform.runtime.refresh(owner, "linear", saved.id);
    expect(submitted).toEqual(["refresh-token", "refresh-token"]);
    expect(await db.getConnectedService(saved.id)).toMatchObject({ status: "active", scopes: ["read"] });
    expect((await fixture().send("/" + saved.id, "DELETE")).status).toBe(200);
    expect(live.size).toBe(0);
  });

  it("does not report disconnection when a gateway times out after Linear rotated the grant", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const live = new Set(["refresh-token"]);
    fetcher.mockImplementation(async (url, options) => {
      const body = new URLSearchParams(String(options?.body));
      if (String(url).endsWith("/oauth/token")) {
        expect(body.get("grant_type")).toBe("refresh_token");
        expect(body.get("refresh_token")).toBe("refresh-token");
        live.delete("refresh-token");
        live.add("unknown-refresh");
        return new Response(null, { status: 504 });
      }
      expect(String(url)).toBe("https://api.linear.app/oauth/revoke");
      return live.delete(body.get("token")!) ? new Response(null) : Response.json({ error: "invalid_token" }, { status: 400 });
    });
    await expect(platform.runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    const calls = fetcher.mock.calls.length;
    await db.raw("UPDATE matrix_google_workspace_credentials SET refresh_lease_until=clock_timestamp() WHERE connection_id=$1", [saved.id]);
    await db.googleWorkspaceStore!.migrate();
    const restarted = fixture();
    expect((await restarted.send("/" + saved.id, "DELETE")).ok).toBe(false);
    expect(live.has("unknown-refresh")).toBe(true);
    await expect(restarted.runtime.execute(owner, saved, { actionId: "viewer" })).rejects.toThrow();
    await expectBlockedBeforeExchange(restarted.runtime);
    expect(fetcher).toHaveBeenCalledTimes(calls + 1);
    expect((await db.getConnectedService(saved.id))?.status).toBe("expired");
    fetcher.mockResolvedValueOnce(Response.json({ access_token: "recovered", refresh_token: "unknown-refresh",
      token_type: "Bearer", expires_in: 86400, scope: "read" }));
    expect((await restarted.send("/" + saved.id, "DELETE")).status).toBe(200);
    expect(live.size).toBe(0);
  });

  it("recovers before consent and retires the recovered grant, never the original", async () => {
    const platform = fixture();
    const saved = await connect(platform);
    const live = liveRefreshTokens("recovered", "replacement");
    fetcher.mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockResolvedValueOnce(Response.json({ error: "invalid_client" }, { status: 401 }));
    await expect(platform.runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    expect((await db.getConnectedService(saved.id))?.status).toBe("expired");
    fetcher.mockImplementationOnce(async (_, init) => {
      expect(new URLSearchParams(String(init?.body)).get("refresh_token")).toBe("refresh-token");
      return Response.json({ access_token: "recovered-access", refresh_token: "recovered",
        token_type: "Bearer", expires_in: 86400, scope: "read" });
    });
    expect(await reconnect(fixture(), "new-access", "replacement")).toMatchObject({ id: saved.id, status: "active" });
    expect([...live]).toEqual(["replacement"]);
    expect((await platform.send("/" + saved.id, "DELETE")).status).toBe(200);
    expect(live.size).toBe(0);
  });

  it("allows only one recovery, even if the grace period expires while the provider replies", async () => {
    const { runtime } = fixture();
    const saved = await connect(fixture());
    const live = liveRefreshTokens("recovered");
    const entered = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockImplementationOnce(async () => { entered.resolve(); return reply.promise; });
    await expect(runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    const first = runtime.refresh(owner, "linear", saved.id);
    await entered.promise;
    try {
      const calls = fetcher.mock.calls.length;
      await expect(fixture().runtime.refresh(other, "linear", saved.id)).rejects.toThrow();
      await expect(fixture().runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
      await db.raw("UPDATE matrix_google_workspace_credentials SET linear_rotation_until=clock_timestamp() WHERE connection_id=$1", [saved.id]);
      expect(await fixture().runtime.revoke(owner, "linear", saved.id)).toBe(false);
      await expectBlockedBeforeExchange(runtime);
      expect(fetcher).toHaveBeenCalledTimes(calls);
    } finally {
      reply.resolve(Response.json({ access_token: "fresh", refresh_token: "recovered", token_type: "Bearer", expires_in: 3600 }));
      await first;
    }
    expect(await fixture().runtime.revoke(owner, "linear", saved.id)).toBe(true);
    expect(live.size).toBe(0);
  });

  it.each(["disconnect", "reconnect", "new workspace"])("allows %s after a lost rotation expires without replay", async mode => {
    const platform = fixture();
    const saved = await connect(platform);
    fetcher.mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(platform.runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    await db.raw("UPDATE matrix_google_workspace_credentials SET linear_rotation_until=clock_timestamp()-interval '1 second' WHERE connection_id=$1", [saved.id]);
    const calls = fetcher.mock.calls.length;
    const restarted = fixture();
    await expect(restarted.runtime.refresh(owner, "linear", saved.id)).rejects.toThrow();
    await expect(restarted.runtime.execute(owner, saved, { actionId: "viewer" })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(calls);
    const revoked: string[] = [];
    fetcher.mockImplementation(async (url, init) => {
      expect(String(url)).toBe("https://api.linear.app/oauth/revoke");
      revoked.push(new URLSearchParams(String(init?.body)).get("token")!);
      return Response.json({ error: "invalid_token" }, { status: 400 });
    });
    if (mode !== "disconnect") {
      await connect(restarted, false, mode === "new workspace" ? "other-project" : "workspace", undefined,
        { access_token: "new-access", refresh_token: "new-refresh" });
      const accounts = await db.listConnectedServices(owner, { includeExpiredFor: ["linear"] });
      expect(accounts.filter(row => row.status === "active")).toHaveLength(1);
      expect(accounts).toHaveLength(mode === "new workspace" ? 2 : 1);
    }
    const response = await restarted.send("/" + saved.id, "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(mode === "reconnect" ? { ok: true } : { ok: true, providerRevocation: "unconfirmed" });
    expect(revoked).toEqual(mode === "reconnect" ? ["refresh-token", "new-refresh"] : ["refresh-token"]);
    expect(await db.getConnectedService(saved.id)).toBeNull();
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
    listAccounts.mockClear();
    const scopedSync = await send("/sync?service=linear", "POST");
    expect(await scopedSync.json()).toMatchObject({ synced: 0, services: expect.arrayContaining([
      expect.objectContaining({ id: direct.id, status: "active" }),
      expect.objectContaining({ id: old.id, status: "reconnect_required" }),
    ]) });
    expect(listAccounts).not.toHaveBeenCalled();
    expect(await (await send("/sync", "POST")).json()).toMatchObject({ synced: 1 });
    expect(listAccounts).toHaveBeenCalledOnce();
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

  it("keeps an expired Linear workspace from transferring its saved label to a sibling", async () => {
    const listAccounts = vi.fn(async () => []);
    const platform = fixture({ listAccounts, getAppInfo: async () => null } as unknown as PipedreamConnectClient);
    const first = await connect(platform);
    await connect(platform, false, "second-workspace", undefined, {
      access_token: "second-access", refresh_token: "second-refresh",
    });
    const second = (await db.listConnectedServices(owner)).find(row => row.id !== first.id)!;
    fetcher.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(platform.runtime.refresh(owner, "linear", first.id)).rejects.toThrow();
    expect((await db.getConnectedService(first.id))?.status).toBe("expired");
    const read = { service: "linear", action: "list_issues", label: fixtureLabel };
    fetcher.mockClear().mockImplementation(async (_url, init) => Response.json(
      String(init?.body).includes("issueCreate") ? { data: { issueCreate: { success: true } } } : issueResponse,
    ));
    for (const cutover of [false, true]) {
      retired = cutover;
      expect.soft((await platform.send("/read-call", "POST", read)).status).toBe(409);
      expect.soft((await platform.send("/call", "POST", { service: "linear", label: fixtureLabel,
        action: "create_issue", params: { teamId: "team", title: "Keep the saved workspace" } })).status).toBe(409);
      expect((await platform.send("/read-call", "POST", { ...read, connectionId: first.id })).ok).toBe(false);
    }
    expect.soft(fetcher.mock.calls.length).toBe(0);
    expect.soft(await (await platform.routes.request("/")).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, status: "reconnect_required" }),
      expect.objectContaining({ id: second.id, status: "active" }),
    ]));
    expect((await platform.send("/read-call", "POST", { ...read, connectionId: second.id })).status).toBe(200);
    retired = false;
    await db.updateAccountLabel(second.id, "Second");
    fetcher.mockClear();
    for (const rollout of [true, false]) {
      enabled = rollout;
      expect.soft((await platform.send("/call", "POST", read)).status).toBe(409);
      expect.soft((await platform.send("/read-call", "POST", read)).status).toBe(409);
      expect.soft(listAccounts.mock.calls.length).toBe(0);
      expect.soft(fetcher.mock.calls.length).toBe(0);
    }
  });
});
