/**
 * No integrations on factory computers (spec 2730 "Employee computer
 * isolation"). A factory computer's gateway refuses integration and
 * connected-account routes, and never proxies to the platform's integration
 * API or starts a local Pipedream client, even when its env is misconfigured.
 */
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  factoryIntegrationPathBlocked, installFactoryIntegrationGuard, isFactoryComputerEnv,
} from "../../../packages/gateway/src/server/factory-integration-guard.js";
import { initializePlatformIntegrations } from "../../../packages/gateway/src/startup/platform-integrations.js";
import { proxyIntegrationRequest } from "../../../packages/gateway/src/integrations/platform-proxy.js";

const FACTORY = { MATRIX_PROVISIONING_CLASS: "factory" };

function gateway(env: NodeJS.ProcessEnv) {
  const app = new Hono();
  installFactoryIntegrationGuard(app, env);
  app.all("*", (c) => c.json({ reached: c.req.path }));
  return app;
}

describe("factory integration guard", () => {
  // Fault: an agent on a factory computer lists, connects or calls the owner's connected accounts.
  it.each([
    ["GET", "/api/integrations"], ["GET", "/api/integrations/available"], ["POST", "/api/integrations/connect/gmail"],
    ["DELETE", "/api/integrations/acc_1"], ["POST", "/api/bridge/service"], ["POST", "/api/bridge/service/gmail/send"],
    ["GET", "/api/bridge/capabilities"], ["POST", "/api/data-imports/refresh"], ["POST", "/api/mcp-servers/core/call"],
    ["GET", "/api/integrations/"], ["GET", "//api//integrations/x"], ["GET", "/API/Integrations"],
  ])("refuses %s %s on a factory computer", async (method, path) => {
    const response = await gateway(FACTORY).request(path, { method });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Integrations are not available on this computer" });
  });

  // Fault: the guard blocks unrelated routes on factory computers, or anything at all elsewhere.
  it("leaves other routes and other computers alone", async () => {
    for (const path of ["/api/factory/local/done", "/api/internal/factory/deliver", "/api/integrationsx", "/api/terminal/workspaces", "/health"]) {
      expect((await gateway(FACTORY).request(path)).status).toBe(200);
    }
    for (const env of [{}, { MATRIX_PROVISIONING_CLASS: "customer" }]) {
      expect((await gateway(env).request("/api/integrations")).status).toBe(200);
    }
    expect(isFactoryComputerEnv(FACTORY)).toBe(true);
    expect(isFactoryComputerEnv({ MATRIX_PROVISIONING_CLASS: " factory " })).toBe(true);
    expect(isFactoryComputerEnv({})).toBe(false);
    expect(factoryIntegrationPathBlocked("/api/bridge/proxy")).toBe(false);
  });

  // Fault: a factory computer with Pipedream settings in its env still mounts local integration routes.
  it("does not start local integrations on a factory computer", async () => {
    const createDb = vi.fn();
    const services = await initializePlatformIntegrations({
      env: { ...FACTORY, PLATFORM_DATABASE_URL: "postgres://x", PIPEDREAM_CLIENT_ID: "a", PIPEDREAM_CLIENT_SECRET: "b", PIPEDREAM_PROJECT_ID: "c" },
      broadcast: () => undefined, createDb: createDb as never,
    });
    expect(services).toEqual({ db: null, client: null, routes: null, resolveUserId: null });
    expect(createDb).not.toHaveBeenCalled();
  });

  // Fault: a code path that skips the route guard still forwards to the platform's integration API.
  it("never proxies an integration request from a factory computer", async () => {
    const previous = process.env.MATRIX_PROVISIONING_CLASS;
    process.env.MATRIX_PROVISIONING_CLASS = "factory";
    try {
      const fetcher = vi.fn(async () => new Response("{}"));
      const app = new Hono();
      app.all("*", (c) => proxyIntegrationRequest(c, { targetBase: "https://platform.example/internal/containers/alice/integrations", machineToken: "t".repeat(64), fetcher }));
      const response = await app.request("/api/integrations/connections");
      expect(response.status).toBe(403);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.MATRIX_PROVISIONING_CLASS;
      else process.env.MATRIX_PROVISIONING_CLASS = previous;
    }
  });
});
