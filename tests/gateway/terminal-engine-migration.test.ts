import { Hono } from "hono";
import { expect, test, vi } from "vitest";
import type { RequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createTerminalEngineRoutes } from "../../packages/gateway/src/terminal/engine-routes.js";

test("migrate-now awaits the Studio flag and admits only the owner within rate and body limits", async () => {
  let on = false;
  let user = "owner";
  const request = vi.fn(async () => true);
  const app = new Hono();
  app.route("/api/terminal/engine", createTerminalEngineRoutes({
    runtime: { engineStatus: async () => null, requestMigration: request },
    terminalOwnerIds: ["owner"],
    getPrincipal: () => ({ userId: user, kind: "owner", authMethod: "clerk" }) as RequestPrincipal,
    enabled: async () => on,
  }));
  const post = (body?: string) => app.request("/api/terminal/engine/migrate-now", { method: "POST", ...(body ? { body } : {}) });
  expect((await post()).status).toBe(503);
  on = true;
  user = "other";
  expect((await post()).status).toBe(403);
  user = "owner";
  expect((await post("x".repeat(2048))).status).toBe(413);
  expect(request).not.toHaveBeenCalled();
  expect((await post()).status).toBe(202);
  expect((await post()).status).toBe(429);
  expect(request).toHaveBeenCalledOnce();
});

test("streams only counts and reason codes to the owner, including a waiting-only pass", async () => {
  let userId = "other";
  const report = { revision: 1, moved: 0, relaunched: 0, waiting: 1, failed: 0, reasons: { needs_you: 1 } } as const;
  const app = createTerminalEngineRoutes({
    runtime: { engineStatus: async () => ({
      engine: "herdr", herdr: { ready: true, managed: true, version: "0.1.23" },
      observedAt: "2026-01-02T14:02:00.000Z", migration: report,
    }) },
    terminalOwnerIds: ["owner"],
    getPrincipal: () => ({ userId }) as RequestPrincipal,
    enabled: async () => true,
  });
  expect((await app.request("/events")).status).toBe(403);
  userId = "owner";
  const response = await app.request("/events");
  const reader = response.body!.getReader();
  try {
    const frame = Buffer.from((await reader.read()).value!).toString();
    expect(frame).toContain("event: terminal.engine.migration");
    expect(JSON.parse(frame.match(/^data: (.*)$/m)![1]!)).toEqual(report);
    expect(report.moved).toBe(0);
  } finally { await reader.cancel(); }
});
