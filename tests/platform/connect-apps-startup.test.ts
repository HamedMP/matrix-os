import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { createConfiguredGoogleWorkspace } from "../../packages/gateway/src/integrations/google-workspace/startup.js";
import * as registry from "../../packages/gateway/src/integrations/registry.js";
import * as gatewayRoutes from "../../packages/gateway/src/integrations/routes.js";
import { createPlatformDb } from "../../packages/gateway/src/platform-db.js";
import { bootstrapConnectApps } from "../../packages/platform/src/connect-apps-startup.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

it("boots the configured provider consent routes without Pipedream and closes each installed runtime before their owned database", async () => {
  const { dialect } = await createTestPGlite();
  const gatewayDb = createPlatformDb({ dialect });
  await gatewayDb.migrate();
  const owner = await gatewayDb.createUser({
    clerkId: "user_test_owner", handle: "owner", displayName: "Owner",
    email: "owner@example.test", containerId: "fixture",
  });

  const closeOrder: string[] = [];
  const originalDestroy = gatewayDb.destroy.bind(gatewayDb);
  const destroy = vi.spyOn(gatewayDb, "destroy").mockImplementation(async () => {
    closeOrder.push("database");
    await originalDestroy();
  });
  const cleanups: (() => Promise<void>)[] = [];
  const modules: Record<string, unknown> = {
    "integrations/routes.js": gatewayRoutes,
    "integrations/registry.js": registry,
    "platform-db.js": { createPlatformDb: () => gatewayDb },
    "integrations/google-workspace/startup.js": {
      async createConfiguredGoogleWorkspace(options: Parameters<typeof createConfiguredGoogleWorkspace>[0]) {
        const workspace = await createConfiguredGoogleWorkspace(options);
        return { ...workspace, async close() { closeOrder.push("workspace"); await workspace.close(); } };
      },
    },
  };
  const loadModule = vi.fn(async <T>(specifier: string): Promise<T> => {
    const path = specifier.replace("../../gateway/dist/", "");
    if (!Object.hasOwn(modules, path)) throw new Error(`Unexpected runtime module: ${path}`);
    return modules[path] as T;
  });

  try {
    const connectors = await bootstrapConnectApps({
      db: {} as PlatformDB,
      env: {
        MATRIX_APP_ORIGIN: "https://app.matrix-os.com",
        GOOGLE_CALENDAR_OAUTH_CLIENT_ID: "123-calendar.apps.googleusercontent.com",
        GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: "calendar-fixture-secret",
        GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/google-workspace/oauth/callback",
        GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 24).toString("base64url"),
        JIRA_CONNECT_OAUTH_CLIENT_ID: "jira-fixture",
        JIRA_CONNECT_OAUTH_CLIENT_SECRET: "jira-fixture-secret",
        JIRA_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/jira/oauth/callback",
        JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 18).toString("base64url"),
        DROPBOX_CONNECT_OAUTH_CLIENT_ID: "dropbox-fixture",
        DROPBOX_CONNECT_OAUTH_CLIENT_SECRET: "dropbox-fixture-secret",
        DROPBOX_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/dropbox/oauth/callback",
        DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 17).toString("base64url"),
        BOX_CONNECT_OAUTH_CLIENT_ID: "box-fixture",
        BOX_CONNECT_OAUTH_CLIENT_SECRET: "box-fixture-secret",
        BOX_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/box/oauth/callback",
        BOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 16).toString("base64url"),
        ZENDESK_CONNECT_OAUTH_CLIENT_ID: "zendesk-fixture",
        ZENDESK_CONNECT_OAUTH_CLIENT_SECRET: "zendesk-fixture-secret",
        ZENDESK_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/zendesk/oauth/callback",
        ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 15).toString("base64url"),
        ASANA_CONNECT_OAUTH_CLIENT_ID: "123456",
        ASANA_CONNECT_OAUTH_CLIENT_SECRET: "asana-fixture-secret",
        ASANA_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/asana/oauth/callback",
        ASANA_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 14).toString("base64url"),
        INTERCOM_CONNECT_OAUTH_CLIENT_ID: "intercom-fixture",
        INTERCOM_CONNECT_OAUTH_CLIENT_SECRET: "intercom-fixture-secret",
        INTERCOM_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/intercom/oauth/callback",
        INTERCOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 13).toString("base64url"),
        AIRTABLE_OAUTH_CLIENT_ID: "airtable-fixture",
        AIRTABLE_OAUTH_CLIENT_SECRET: "airtable-fixture-secret",
        AIRTABLE_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/airtable/oauth/callback",
        AIRTABLE_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 12).toString("base64url"),
        CLICKUP_CONNECT_OAUTH_CLIENT_ID: "clickup-fixture",
        CLICKUP_CONNECT_OAUTH_CLIENT_SECRET: "clickup-fixture-secret",
        CLICKUP_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/clickup/oauth/callback",
        CLICKUP_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 11).toString("base64url"),
        TODOIST_CONNECT_OAUTH_CLIENT_ID: "todoist-fixture",
        TODOIST_CONNECT_OAUTH_CLIENT_SECRET: "todoist-fixture-secret",
        TODOIST_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/todoist/oauth/callback",
        TODOIST_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 10).toString("base64url"),
        HUBSPOT_CONNECT_OAUTH_CLIENT_ID: "51365516-be92-4419-869a-2c391d7abf2e",
        HUBSPOT_CONNECT_OAUTH_CLIENT_SECRET: "hubspot-fixture-secret",
        HUBSPOT_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/hubspot/oauth/callback",
        HUBSPOT_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64url"),
        STRIPE_CONNECT_OAUTH_CLIENT_ID: "ca_StripeFixture",
        STRIPE_CONNECT_OAUTH_DEVELOPER_KEY: ["rk", "test", "fixtureOAuthKeyOnly"].join("_"),
        STRIPE_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/stripe/oauth/callback",
        STRIPE_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64url"),
        XERO_CONNECT_OAUTH_CLIENT_ID: "xero-fixture",
        XERO_CONNECT_OAUTH_CLIENT_SECRET: "xero-fixture-secret",
        XERO_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/xero/oauth/callback",
        XERO_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64url"),
        QUICKBOOKS_CONNECT_OAUTH_CLIENT_ID: "quickbooks-fixture",
        QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET: "quickbooks-fixture-secret",
        QUICKBOOKS_CONNECT_ENVIRONMENT: "sandbox",
        QUICKBOOKS_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/quickbooks/oauth/callback",
        QUICKBOOKS_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 6).toString("base64url"),
        ZOOM_CONNECT_OAUTH_CLIENT_ID: "zoom-fixture",
        ZOOM_CONNECT_OAUTH_CLIENT_SECRET: "zoom-fixture-secret",
        ZOOM_CONNECT_WEBHOOK_SECRET: "zoom-fixture-webhook",
        ZOOM_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/zoom/oauth/callback",
        ZOOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString("base64url"),
        X_CONNECT_OAUTH_CLIENT_ID: "x-fixture",
        X_CONNECT_OAUTH_CLIENT_SECRET: "x-fixture-secret",
        X_CONNECT_OAUTH_CALLBACK_URL: "https://app.matrix-os.com/api/integrations/twitter/oauth/callback",
        X_CONNECT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString("base64url"),
      },
      platformDatabaseUrl: "postgres://fixture/platform",
      backgroundWorkersEnabled: false,
      platformSecret: "matrix-platform-fixture",
      serverFlags: { configured: true, evaluate: async () => true, onFlagChange: vi.fn(), shutdown: vi.fn() },
      registerStartupCleanup: cleanup => cleanups.push(cleanup),
      managedMcpPresetProxy: undefined,
      loadModule,
    });
    expect(connectors.integrationRoutes).toBeDefined();
    const app = new Hono<{ Variables: { platformUserId: string } }>();
    app.use("*", async (c, next) => { c.set("platformUserId", owner.clerk_id); await next(); });
    app.route("/", connectors.integrationRoutes!);
    for (const [service, family] of [["google_calendar", "google-workspace"], ["jira", "jira"], ["dropbox", "dropbox"], ["box", "box"], ["zendesk", "zendesk"], ["asana", "asana"], ["intercom", "intercom"], ["airtable", "airtable"], ["clickup", "clickup"], ["todoist", "todoist"], ["hubspot", "hubspot"], ["stripe", "stripe"], ["xero_accounting_api", "xero"], ["quickbooks", "quickbooks"], ["zoom", "zoom"], ["twitter", "twitter"]]) {
      const response = await app.request("/connect", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ service }),
      });
      expect(response.status, `OAuth start for ${service}`).toBe(200);
      const { url } = await response.json();
      expect(new URL(url).pathname).toBe(`/api/integrations/${family}/oauth/authorize`);
    }
    expect(loadModule.mock.calls.flat().some(path => String(path).endsWith("pipedream.js"))).toBe(false);
    expect(cleanups).toHaveLength(1);
    await Promise.all([connectors.integrationShutdown!(), cleanups[0]!()]);
    expect(closeOrder).toEqual(["workspace", "database"]);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    await Promise.all(cleanups.map(cleanup => cleanup()));
    if (destroy.mock.calls.length === 0) await originalDestroy();
  }
});
