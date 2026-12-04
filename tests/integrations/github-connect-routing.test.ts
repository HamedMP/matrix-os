import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { createGoogleWorkspaceRuntime, type GoogleWorkspaceProvider } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createGitHubConnectAction } from "../../packages/gateway/src/integrations/github-connect-apps/transport.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const origin = "https://matrix.example.test";
const root = "/api/integrations";
const githubAuthorize = `${root}/github/oauth/authorize`;
const githubCallback = `${root}/github/oauth/callback`;
const read = { service: "github", action: "list_prs", params: { repo: "owner/repo", page: 2, per_page: 5 } };
const credentials = { accessToken: "gho_fixture", clientId: "fixture", subject: "12345", scopes: ["repo", "notifications"] };

describe("GitHub Connect Apps routing", () => {
  let db: PlatformDb;
  let owner: string;
  let other: string;
  let actor: string;
  beforeEach(async () => {
    ({ db } = await createTestIntegrationDb());
    await db.googleWorkspaceStore!.migrate();
    owner = (await db.createUser({ clerkId: "user_github", handle: "github-owner", displayName: "Owner",
      email: "owner@example.test", containerId: "github-owner" })).id;
    other = (await db.createUser({ clerkId: "user_other", handle: "github-other", displayName: "Other",
      email: "other@example.test", containerId: "github-other" })).id;
    actor = owner;
  });
  afterEach(async () => { await db.destroy(); });

  function fixture(pipedream?: PipedreamConnectClient, oauth?: Partial<GoogleWorkspaceProvider["oauth"]>,
    nativeAction: GoogleWorkspaceProvider["action"] = async () => ({ data: [{ number: 42 }] })) {
    let retired = false;
    const action = vi.fn(nativeAction);
    const revoke = vi.fn<GoogleWorkspaceProvider["oauth"]["revoke"]>(async () => undefined);
    const runtime = createGoogleWorkspaceRuntime({ store: db.googleWorkspaceStore!, githubEncryptionKey: Buffer.alloc(32, 99),
      browserOrigin: origin, isEnabled: async (_id, service) => service === "github",
      isLegacyRetired: async (id, service) => retired && id === owner && service === "github",
      providers: { github: { oauth: { authorize: () => "https://github.com/login/oauth/authorize",
        exchange: async () => ({ subject: "12345", displayName: "octocat", email: null, credentials }),
        refresh: async () => credentials, revoke, ...oauth }, action } },
    });
    const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => actor, googleWorkspace: runtime, pipedream });
    const request = (path: string, method: string, data?: unknown) => routes.request(path, { method,
      ...(data ? { headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {}),
    });
    return { routes, request, action, revoke, retire() { retired = true; } };
  }

  async function connect({ routes, request }: ReturnType<typeof fixture>, label?: string) {
    const response = await request("/connect", "POST", { service: "github", redirectUri: "matrixos://integrations", label });
    expect(response.status).toBe(200);
    const { url } = await response.json();
    const launch = new URL(url);
    expect(isMatrixOAuthAuthorizeUrl(url, "github", origin)).toBe(true);
    expect(isMatrixOAuthAuthorizeUrl(url, "linear", origin)).toBe(false);
    expect(launch.pathname).toBe(githubAuthorize);
    const authorize = launch.pathname.slice(root.length) + launch.search;
    actor = other;
    expect((await routes.request(authorize)).status).toBe(403);
    actor = owner;
    const browser = await routes.request(authorize);
    expect(browser.headers.get("location")).toBe("https://github.com/login/oauth/authorize");
    const cookie = browser.headers.get("set-cookie")!.split(";", 1)[0]!;
    const callback = githubCallback.slice(root.length) + launch.search + "&code=provider-code";
    expect((await routes.request(callback)).status).toBe(403);
    const completed = await routes.request(callback, { headers: { cookie } });
    expect(completed.status).toBe(302);
    expect(completed.headers.get("location")).toBe("matrixos://integrations");
    expect((await routes.request(callback, { headers: { cookie } })).status).toBe(400);
    return (await db.listConnectedServices(owner)).find(row => row.pipedream_account_id.startsWith("matrix_github_"))!;
  }

  it("shows the GitHub icon in the native catalog without Pipedream", async () => {
    const response = await fixture().request("/available", "GET");
    expect(response.status).toBe(200);
    const catalog: { id: string; logoUrl: string }[] = await response.json();
    expect(catalog.find(service => service.id === "github")?.logoUrl).toBe("https://github.githubassets.com/favicons/favicon.png");
  });

  it("keeps the existing scoped read and owner cleanup on a GitHub grant without Pipedream", async () => {
    const platform = fixture();
    const row = await connect(platform);
    expect(row).toMatchObject({ service: "github", user_id: owner, account_label: "octocat" });
    expect((await db.getUserById(owner))?.pipedream_external_id).toBeNull();
    const binding = { ...read, label: row.account_label, accountBinding: { service: "github", accountLabel: row.account_label,
      connectionId: row.id, expectedEmail: null } };
    actor = other;
    expect((await platform.request("/read-call", "POST", binding)).status).toBe(400);
    actor = owner;
    expect((await platform.request("/read-call", "POST", { ...binding, action: "create_issue" })).status).toBe(403);
    expect(platform.action).not.toHaveBeenCalled();
    expect(await (await platform.request("/read-call", "POST", binding)).json()).toMatchObject({ data: [{ number: 42 }] });
    expect(platform.action).toHaveBeenCalledWith(credentials, expect.objectContaining({ actionId: read.action, params: read.params }));
    expect((await platform.request(`/${row.id}`, "DELETE")).status).toBe(200);
    expect(platform.revoke).toHaveBeenCalledOnce();
    expect(await db.listConnectedServices(owner)).toEqual([]);
  });

  it.each(["/call", "/read-call"])("maps GitHub permission refusals and rate limits on %s", async path => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message: "fixture repository detail" }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ message: "fixture throttle detail" }, { status: 403, headers: { "Retry-After": "21" } }));
    const platform = fixture(undefined, undefined, createGitHubConnectAction({ fetcher }));
    const row = await connect(platform);
    const input = { ...read, connectionId: row.id, ...(path === "/read-call" ? { label: row.account_label } : {}) };
    const denied = await platform.request(path, "POST", input);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "Integration access denied. Check the connected account's permissions." });
    const limited = await platform.request(path, "POST", input);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("21");
    expect(await limited.json()).toEqual({ error: "Rate limited by provider. Please try again later.", retry_after: 21 });
  });

  it("retries provider disconnect using the durably rotated GitHub token", async () => {
    const rotated = { ...credentials, accessToken: "gho_rotated" };
    const prepareRevocation = vi.fn<NonNullable<GoogleWorkspaceProvider["oauth"]["prepareRevocation"]>>()
      .mockImplementationOnce(async () => rotated).mockImplementationOnce(async credential => credential);
    const revoke = vi.fn<GoogleWorkspaceProvider["oauth"]["revoke"]>()
      .mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
    const platform = fixture(undefined, { prepareRevocation, revoke });
    const row = await connect(platform);
    expect((await platform.request(`/${row.id}`, "DELETE")).status).toBe(502);
    expect((await platform.request("/call", "POST", { ...read, connectionId: row.id })).status).toBe(409);
    await db.raw("UPDATE matrix_google_workspace_credentials SET revoke_lease_until=clock_timestamp() WHERE connection_id=$1", [row.id]);
    expect((await platform.request(`/${row.id}`, "DELETE")).status).toBe(200);
    expect(prepareRevocation.mock.calls.map(([credential]) => credential.accessToken)).toEqual(["gho_fixture", "gho_rotated"]);
    expect(revoke.mock.calls.map(([credential]) => credential.accessToken)).toEqual(["gho_rotated", "gho_rotated"]);
    expect(await db.listConnectedServices(owner)).toEqual([]);
  });

  it("keeps the legacy grant visible for explicit revoke and stops using it after cutover", async () => {
    const old = await db.connectService({ userId: owner, service: "github", pipedreamAccountId: "apn_github",
      accountLabel: "Work", scopes: [] });
    const proxyGet = vi.fn(async () => [{ number: 10 }]);
    const revokeAccount = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
    const platform = fixture({ getAppInfo: vi.fn(async () => null), proxyGet, revokeAccount } as unknown as PipedreamConnectClient);
    const direct = await connect(platform, "Work");
    const call = { ...read, connectionId: old.id };
    expect((await platform.request("/call", "POST", call)).status).toBe(200);
    platform.retire();
    expect((await platform.request("/call", "POST", call)).status).toBe(409);
    expect((await platform.request(`/${old.id}/refresh`, "POST")).status).toBe(409);
    expect(proxyGet).toHaveBeenCalledOnce();
    expect(await (await platform.request("/call", "POST", { ...call, connectionId: direct.id })).json()).toMatchObject({ data: [{ number: 42 }] });
    expect((await platform.request(`/${old.id}`, "DELETE")).status).toBe(502);
    expect((await platform.request(`/${old.id}`, "DELETE")).status).toBe(200);
    expect(revokeAccount.mock.calls).toEqual([["apn_github"], ["apn_github"]]);
    expect((await db.getConnectedService(direct.id))?.status).toBe("active");
  });
});
