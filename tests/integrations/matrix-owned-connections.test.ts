import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIntegrationRoutes } from "../../packages/gateway/src/integrations/routes.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";
import type { PlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

const WEBHOOK_SECRET = "whsec_managed_test";

describe("Matrix-owned connection lifecycle", () => {
    let db: PlatformDb;
    let userId: string;
    beforeEach(async () => {
      ({ db } = await createTestIntegrationDb());
      userId = (await db.createUser({
        clerkId: "clerk_direct", handle: "direct", displayName: "Direct",
        email: "direct@example.test", containerId: "container_direct",
      })).id;
    });
    afterEach(async () => { await db.destroy(); });
    const connectionId = "d9bfe57c-9fb3-42d3-b186-40b792c1e999";
    function managedBroker() {
      return {
        listConnections: vi.fn().mockResolvedValue([{
          id: connectionId, service: "posthog_oauth", account_label: "PostHog",
          account_email: null, scopes: ["project:read"], status: "active",
          connected_at: "2026-11-30T10:00:00Z", last_used_at: null,
        }]),
        connect: vi.fn().mockResolvedValue({ url: "https://oauth.posthog.com/oauth/authorize/" }),
        call: vi.fn().mockResolvedValue({ projects: [] }),
        disconnect: vi.fn().mockResolvedValue(true),
        refresh: vi.fn(async (_userId: string, id: string) => id === connectionId ? "posthog_oauth" : null),
      };
    }

    it("starts, lists, refreshes, and disconnects a direct account without a legacy client", async () => {
      const broker = managedBroker();
      const broadcast = vi.fn();
      const routes = createIntegrationRoutes({
        db, webhookSecret: "", resolveUserId: async () => userId, mcpPresetBroker: broker, broadcast,
      });
      expect(await (await routes.request("/available")).json()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "posthog_oauth" }),
      ]));
      expect(await (await routes.request("/available")).json()).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "posthog" }),
      ]));
      const connect = (service: string) => routes.request("/connect", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ service }),
      });
      expect(await (await connect("posthog_oauth")).json()).toMatchObject({ url: "https://oauth.posthog.com/oauth/authorize/" });
      expect((await connect("posthog")).status).toBe(400);
      expect((await connect("stripe")).status).toBe(503);
      expect(await (await routes.request("/sync", { method: "POST" })).json()).toMatchObject({
        synced: 0, services: [{ id: connectionId, service: "posthog_oauth" }],
      });
      expect(await (await routes.request(`/${connectionId}/status`)).json()).toMatchObject({ service: "posthog_oauth", status: "active" });
      const refresh = await routes.request(`/${connectionId}/refresh`, { method: "POST" });
      expect(refresh.status).toBe(200);
      expect(await refresh.json()).toEqual({ id: connectionId, status: "active", service: "posthog_oauth" });
      expect(broker.refresh).toHaveBeenCalledExactlyOnceWith(userId, connectionId);
      expect((await routes.request(`/${connectionId}`, { method: "DELETE" })).status).toBe(200);
      expect(broadcast).toHaveBeenCalledExactlyOnceWith({ type: "integration:disconnected", service: "posthog_oauth", id: connectionId });
      expect(broker.disconnect).toHaveBeenCalledWith(userId, connectionId);
    });

    it.each(["posthog_oauth&service=gmail", "%2Funknown", "__proto__"])("rejects ambiguous or invalid reconciliation service %s", async query => {
      const routes = createIntegrationRoutes({
        db, webhookSecret: "", resolveUserId: async () => userId, mcpPresetBroker: managedBroker(),
      });
      expect((await routes.request(`/sync?service=${query}`, { method: "POST" })).status).toBe(400);
    });

    it("skips legacy reconciliation for a direct sign-in even on mixed runtimes", async () => {
      const legacy = { getAppInfo: vi.fn().mockResolvedValue(null), listAccounts: vi.fn().mockRejectedValue(new Error("Legacy is offline")) } as unknown as PipedreamConnectClient;
      const routes = createIntegrationRoutes({
        db, pipedream: legacy, webhookSecret: WEBHOOK_SECRET,
        resolveUserId: async () => userId, mcpPresetBroker: managedBroker(),
      });
      const response = await routes.request("/sync?service=posthog_oauth", { method: "POST" });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ synced: 0, services: [{ id: connectionId }] });
      expect(legacy.listAccounts).not.toHaveBeenCalled();
    });

    it.each(["posthog_oauth", "posthog"])("pins the %s gallery read to the selected native account", async service => {
      const broker = managedBroker();
      const routes = createIntegrationRoutes({ db, webhookSecret: "", resolveUserId: async () => userId, mcpPresetBroker: broker });
      const read = (id: string, expectedEmail: string | null) => routes.request("/read-call", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service, action: "list_projects", label: "PostHog", galleryImport: true,
          accountBinding: { service, connectionId: id, accountLabel: "PostHog", expectedEmail } }),
      });
      expect((await read("wrong_account", null)).status).toBe(403);
      expect((await read(connectionId, "wrong@example.test")).status).toBe(403);
      expect(broker.call).not.toHaveBeenCalled();
      expect((await read(connectionId, null)).status).toBe(200);
      expect(broker.call).toHaveBeenCalledExactlyOnceWith({
        userId, service: expect.objectContaining({ id: "posthog_oauth" }),
        actionId: "list_projects", params: undefined, connectionId,
      });
    });
});
