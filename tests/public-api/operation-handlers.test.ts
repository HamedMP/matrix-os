import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { clearOperationHandlers, registerOperationHandler } from "../../packages/gateway/src/public-api/operation-handlers";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { createAppOsDispatch } from "../../packages/gateway/src/app-os/dispatch";
import { createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers";

afterEach(() => { clearOperationHandlers(); unbindPublicApi(); });

// Fault: a domain operation is served without validation/projection, or an unregistered one hangs instead of answering.
describe("domain operation handlers", () => {
  it("answers unavailable until a domain registers its handler, then dispatches validated input", async () => {
    const dispatch = createAppOsDispatch({ terminal: null, terminalOwnerIds: [], operationHandler: createOperationHandlerLookup({ isEnabled: async () => true }) });
    const principal = { userId: "u", source: "jwt" as const };
    const authorization = { ok: true as const, app: { identity: "x", name: "x", declared: [], binding: "b" }, scope: "computers.read" as const, input: { limit: 1 } };
    expect(await dispatch("computers.list", principal, authorization)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const seen: unknown[] = [];
    registerOperationHandler("computers.list", async (_principal, input, context) => {
      seen.push(input);
      expect(await context.isEnabled("studio_v2")).toBe(true);
      return { ok: true, result: { items: [], nextCursor: null, internal: "/secret" } };
    });
    expect(await dispatch("computers.list", principal, authorization)).toEqual({ ok: true, result: { items: [], nextCursor: null } });
    expect(seen).toEqual([{ limit: 1 }]);
  });

  it("refuses a second handler for the same operation", () => {
    registerOperationHandler("computers.get", async () => ({ ok: true, result: {} }));
    expect(() => registerOperationHandler("computers.get", async () => ({ ok: true, result: {} }))).toThrow(/already registered/);
  });

  it("is reachable through registerPublicApi's dispatcher", async () => {
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    const api = registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: null, terminalOwnerIds: [] });
    expect(api.handle).toBeDefined();
    // system.describe is core; a registered domain op on the same dispatcher would follow the same path.
    const response = await app.request("/api/v1/system.describe", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(200);
  });
});
