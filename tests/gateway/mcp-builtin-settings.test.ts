import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { registerCustomMcpGatewayRoutes } from "../../packages/gateway/src/integrations/custom-mcp/gateway-routes.js";
import { createCustomMcpRoutes } from "../../packages/gateway/src/integrations/custom-mcp/routes.js";
import { Kysely } from "kysely";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createMcpBuiltinSettingsRoutes, createMcpBuiltinPreferences } from "../../packages/gateway/src/mcp-builtin-settings.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import type { McpBuiltinId } from "@matrix-os/contracts/public-api/mcp";
import { createPlatformDb } from "../../packages/gateway/src/platform-db.js";

afterEach(() => vi.unstubAllEnvs());

it("sets a built-in for the owner without allowing a different principal or invalid payload", async () => {
  const app = new Hono();
  let disabled: McpBuiltinId[] = [];
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, c.req.header("x-fixture-user") ?? "owner");
    await next();
  });
  app.route("/", createMcpBuiltinSettingsRoutes({
    env: { MATRIX_USER_ID: "owner", NODE_ENV: "production" },
    isEnabled: async () => true,
    read: async () => disabled,
    write: async (id, on) => {
      disabled = disabled.filter(value => value !== id);
      if (!on) disabled.push(id);
      return disabled;
    },
    count: async () => ({ "matrix-core": 5, "matrix-agents": 2, "matrix-browser": null, "matrix-memory": 4 }),
  }));
  const path = "/api/studio/mcp/builtins";
  const set = (id: string, payload: unknown, user = "owner") => app.request(path + "/" + id, {
    method: "PUT", headers: { "content-type": "application/json", "x-fixture-user": user }, body: JSON.stringify(payload),
  });
  expect((await set("matrix-memory", { enabled: false }, "other")).status).toBe(403);
  expect((await set("matrix-memory", { enabled: false, extra: true })).status).toBe(400);
  expect((await set("connected-server", { enabled: false })).status).toBe(400);
  expect((await set("matrix-browser", { enabled: false })).status).toBe(503);
  expect(disabled).toEqual([]);
  expect(await (await set("matrix-memory", { enabled: false })).json()).toMatchObject({
    server: { id: "matrix-memory", enabled: false, status: "disabled", toolCount: 4 },
  });
  expect(await (await set("matrix-memory", { enabled: false })).json()).toMatchObject({ server: { enabled: false } });
  expect(await (await app.request(path)).json()).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ id: "matrix-memory", enabled: false })]),
  });
});

it("persists independent group settings across readers while isolating the owner and selected slot", async () => {
  const instance = await createTestPGlite();
  const db = new Kysely({ dialect: instance.dialect });
  try {
    const first = createMcpBuiltinPreferences(db, "owner", "primary");
    await first.write("matrix-memory", false);
    await first.write("matrix-agents", false);
    const reloaded = createMcpBuiltinPreferences(db, "owner", "primary");
    expect(await reloaded.readForRun()).toEqual(expect.arrayContaining(["matrix-memory", "matrix-agents"]));
    expect(await createMcpBuiltinPreferences(db, "owner", "preview").readForRun()).toEqual([]);
    expect(await createMcpBuiltinPreferences(db, "other", "primary").readForRun()).toEqual([]);
    await reloaded.write("matrix-memory", true);
    expect(await first.readForRun()).toEqual(["matrix-agents"]);
  } finally {
    await db.destroy();
  }
});

it("passes the verified owner's revisioned turn-off to the existing custom MCP router", async () => {
  vi.stubEnv("MATRIX_USER_ID", "owner");
  vi.stubEnv("MATRIX_CLERK_USER_ID", "");
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, c.req.header("x-fixture-user") ?? "owner");
    await next();
  });
  const patch = vi.fn(async (_user, id, update) => ({ id, revision: update.revision + 1, enabled: update.enabled }));
  const backend = createCustomMcpRoutes({ broker: { patch } as never, resolveUserId: async () => "broker-owner" });
  registerCustomMcpGatewayRoutes(app, {
    homePath: "/tmp",
    platformProxy: {
      internalPlatformUrl: "https://platform.example", handle: "fixture", token: "fixture",
      request: c => backend.request(new Request("https://platform.example/" + c.req.path.split("/").at(-1), c.req.raw)),
    },
  });
  const id = "550e8400-e29b-41d4-a716-446655440000";
  const set = (user: string, input: unknown) => app.request("/api/mcp-servers/" + id, {
    method: "PATCH", headers: { "content-type": "application/json", "x-fixture-user": user }, body: JSON.stringify(input),
  });
  expect((await set("different-owner", { revision: 3, enabled: false })).status).toBe(403);
  expect((await set("owner", { enabled: false })).status).toBe(400);
  const turnedOff = await set("owner", { revision: 3, enabled: false });
  expect(await turnedOff.json()).toEqual({ id, revision: 4, enabled: false });
  expect(patch).toHaveBeenCalledExactlyOnceWith("broker-owner", id, { revision: 3, enabled: false });
});

it("keeps the most recent retry diagnosis for the owning connection revision", async () => {
  const instance = await createTestPGlite();
  const db = createPlatformDb({ dialect: instance.dialect });
  try {
    await db.migrate();
    const owner = await db.createUser({ clerkId: "user_mcp", handle: "fixture", displayName: "Owner",
      email: "owner@example.test", containerId: "fixture" });
    const other = await db.createUser({ clerkId: "user_other", handle: "other", displayName: "Other",
      email: "other@example.test", containerId: "other" });
    const server = await db.createCustomMcpServer({ userId: owner.id, name: "Test", url: "https://example.test/mcp",
      authMode: "none", pendingExpiresAt: new Date() });
    const failure = { revision: server.revision, attempts: 3, lastError: "unreachable" } as const;
    await db.recordCustomMcpDiagnostics(other.id, server.id, failure);
    expect(await db.listCustomMcpDiagnostics(owner.id)).toEqual(new Map());
    await db.recordCustomMcpDiagnostics(owner.id, server.id, failure);
    expect((await db.listCustomMcpDiagnostics(owner.id)).get(server.id)).toEqual(failure);
    expect(await db.listCustomMcpDiagnostics(other.id)).toEqual(new Map());
    const turnedOff = await db.updateCustomMcpServer(server.id, owner.id, server.revision, { status: "disabled", enabled: false });
    expect(turnedOff?.status).toBe("disabled");
    await db.recordCustomMcpDiagnostics(owner.id, server.id, failure);
    expect(await db.listCustomMcpDiagnostics(owner.id)).toEqual(new Map());
  } finally {
    await db.destroy();
  }
});
