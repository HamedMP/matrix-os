import { expect, it, vi } from "vitest";
import { createPlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import { createOutlookRuntime } from "../../packages/gateway/src/integrations/outlook/runtime.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import type { ServerFeatureFlags } from "../../packages/platform/src/feature-flags/server-flags.js";
import { createApp } from "../../packages/platform/src/main.js";
import { outlookOwnerFlags } from "../../packages/platform/src/outlook-integration.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { cleanupProxyRoutingTest, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

it("lists installed Outlook services on the public app domain while keeping consent and agent discovery owner-gated", async () => {
  const db = await setupProxyRoutingTest();
  const users = createPlatformDb({ dialect: (await createTestPGlite()).dialect });
  try {
    await users.migrate();
    await users.createUser({
      clerkId: "user_alice", handle: "alice", displayName: "Alice", email: "alice@example.test", containerId: "test-machine",
    });
    const mail = "microsoft_outlook";
    const calendar = "microsoft_outlook_calendar";
    let enrolled = false;
    const evaluate = vi.fn<ServerFeatureFlags["evaluate"]>(async (flag, subject) =>
      enrolled && flag === "outlook-mail-matrix-oauth" && subject.distinctId === "user_alice");
    const fetcher = vi.fn<typeof fetch>(async () => { throw new Error("No external calls expected"); });
    const outlook = await createOutlookRuntime({
      db: users, fetcher, clientId: "99c876a4-a5bd-4ad4-82ab-80a7d58ca7ad", clientSecret: "test-only",
      encryptionKey: Buffer.alloc(32, 17).toString("hex"),
      redirectUri: "https://app.matrix-os.com/api/integrations/outlook/oauth/callback",
      ...outlookOwnerFlags({ users, flags: { configured: true, evaluate, onFlagChange: vi.fn(), shutdown: vi.fn() } }),
    });
    const integrationRoutes = createIntegrationRoutes({
      db: users, outlook, outlookGraph: outlook.graph, webhookSecret: "", pipedreamAvailable: false,
      resolveUserId: async c => {
        const principal = c.get("platformUserId");
        return principal ? (await users.getUserByClerkId(principal))?.id ?? null : null;
      },
    });
    const app = createApp({
      db, integrationRoutes, orchestrator: stubOrchestrator(), platformSecret: "platform-secret",
      clerkAuth: createClerkAuth({ verifyToken: async token => {
        if (token !== "fixture-owner") throw new Error("invalid token");
        return { sub: "user_alice" };
      } }),
    });
    const anonymous = { host: "app.matrix-os.com" };
    const owner = { ...anonymous, authorization: "Bearer fixture-owner" };
    const catalog = async (path: string, headers: Record<string, string>) => {
      const response = await app.request("/api/integrations/" + path, { headers });
      expect(response.status).toBe(200);
      return await response.json() as Array<{ id: string }>;
    };
    const connect = (service: string, headers: Record<string, string>) => app.request("/api/integrations/connect", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ service }),
    });

    const installed = await catalog("available", anonymous);
    expect.soft(installed.map(item => item.id)).toEqual(expect.arrayContaining([mail, calendar]));
    expect(installed.map(item => item.id)).not.toContain("google_docs");
    expect(JSON.stringify(installed)).not.toMatch(/user_alice|alice@example|test-only|outlook-mail-matrix-oauth/);
    expect(evaluate).not.toHaveBeenCalled();
    expect((await app.request("/api/integrations/agent-catalog", { headers: anonymous })).status).toBe(401);
    expect((await connect(mail, { ...anonymous, "x-platform-user-id": "user_alice" })).status).toBe(401);
    expect((await catalog("agent-catalog", owner)).map(item => item.id)).not.toContain(mail);
    expect((await connect(mail, owner)).status).toBe(503);

    enrolled = true;
    evaluate.mockClear();
    expect(await catalog("available", owner)).toEqual(installed);
    expect(evaluate).not.toHaveBeenCalled();
    const visible = (await catalog("agent-catalog", owner)).map(item => item.id);
    expect(visible).toContain(mail);
    expect(visible).not.toContain(calendar);
    expect((await connect(calendar, owner)).status).toBe(503);
    const start = await connect(mail, owner);
    expect(start.status).toBe(200);
    const { url } = await start.json();
    expect(new URL(url).pathname).toBe("/api/integrations/outlook/oauth/authorize");
    expect(fetcher).not.toHaveBeenCalled();
    await outlook.close();
  } finally {
    await users.destroy();
    await cleanupProxyRoutingTest(db);
  }
}, 20_000);
