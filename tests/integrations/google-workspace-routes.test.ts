import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createGoogleDriveAction, GOOGLE_DRIVE_SCOPE } from "../../packages/gateway/src/integrations/google-workspace/drive.js";
import { createGoogleWorkspaceOAuth, GOOGLE_WORKSPACE_CALLBACK } from "../../packages/gateway/src/integrations/google-workspace/oauth.js";
import { createGoogleWorkspaceRuntime } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";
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

  function fixture() {
    const workspace = createGoogleWorkspaceRuntime({ store: db.googleWorkspaceStore!, encryptionKey: Buffer.alloc(32, 24),
      browserOrigin: origin, isEnabled: async () => enabled, providers: { google_drive: {
        oauth: createGoogleWorkspaceOAuth({ clientId: "123-test.apps.googleusercontent.com", clientSecret: "fixture-secret",
          redirectUri, scopes: [GOOGLE_DRIVE_SCOPE], fetcher }), action: createGoogleDriveAction({ fetcher }),
      } } });
    const dependencies = { db, webhookSecret: "", resolveUserId: async () => activeUser, googleWorkspace: workspace };
    return createIntegrationRoutes(dependencies);
  }

  it("connects, reads, and explicitly revokes a Drive account without a legacy client or external ID", async () => {
    const routes = fixture();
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

    enabled = false;
    expect((await call()).ok).toBe(false);
    fetcher.mockResolvedValueOnce(new Response(null));
    expect((await routes.request(`/${account.id}`, { method: "DELETE" })).status).toBe(200);
    expect(String(fetcher.mock.calls[3]![0])).toBe("https://oauth2.googleapis.com/revoke");
    expect(await db.listConnectedServices(owner)).toEqual([]);
  });
});
