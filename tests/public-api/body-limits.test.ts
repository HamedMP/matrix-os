import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";

afterEach(() => unbindPublicApi());
function gateway() {
  const app = new Hono();
  app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
  registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: null, terminalOwnerIds: [] });
  return app;
}
const post = (app: Hono, op: string, body: unknown) => app.request(`/api/v1/${op}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Codex P1: the 16 KiB adapter limit refused valid view documents the repository accepts (256 KiB).
describe("public API body limits", () => {
  it("accepts a 20 KiB view document on views.state.patch", async () => {
    const response = await post(gateway(), "views.state.patch", { view: "studio", baseRevision: 0, document: { notes: "x".repeat(20 * 1024) } });
    expect(response.status).not.toBe(413);
  });

  it("still refuses an oversized body elsewhere, and past the view-state envelope", async () => {
    const app = gateway();
    expect((await post(app, "themes.list", { pad: "x".repeat(20 * 1024) })).status).toBe(413);
    expect((await post(app, "views.state.patch", { view: "studio", baseRevision: 0, document: { notes: "x".repeat(310 * 1024) } })).status).toBe(413);
  });
});
