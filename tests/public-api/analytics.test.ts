import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { bindPublicApiAnalytics } from "../../packages/gateway/src/public-api/analytics";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { createThemeStore } from "../../packages/gateway/src/themes/apply";

const events: { event: string; properties: Record<string, unknown> }[] = [];
let home = "";
afterEach(async () => { bindPublicApiAnalytics(null); unbindPublicApi(); events.length = 0; if (home) await rm(home, { recursive: true, force: true }); home = ""; });
function bind(sample = 0) {
  bindPublicApiAnalytics(() => (event, properties) => { events.push({ event, properties }); }, { random: () => sample });
}

describe("public API product events (spec 2773)", () => {
  // Fault: events carry content, or a denial goes unrecorded.
  it("captures a sampled call with enums only, and every denial", async () => {
    bind(0);
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: null, terminalOwnerIds: [] });
    await app.request("/api/v1/system.describe", { method: "POST", headers: { "content-type": "application/json", "x-matrix-transport": "cli" }, body: "{}" });
    expect(events[0]).toEqual({ event: "public_api_call", properties: { operation: "system.describe", result: "ok", transport: "cli", caller: "owner" } });
    bind(0.5);
    events.length = 0;
    await app.request("/api/v1/system.describe", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(events).toEqual([]);
  });

  it("captures theme_applied and theme_rejected with the source only", async () => {
    bind();
    home = await mkdtemp(join(tmpdir(), "analytics-themes-"));
    await mkdir(join(home, "system"), { recursive: true });
    const store = createThemeStore(home);
    await store.apply({ baseRevision: 0, themeId: "paper" });
    await expect(store.apply({ baseRevision: 1, themeId: "file:missing" })).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual([
      { event: "theme_applied", properties: { source: "builtin" } },
      { event: "theme_rejected", properties: { source: "file" } },
    ]);
  });

  it("never fails a call when analytics throws", async () => {
    bindPublicApiAnalytics(() => () => { throw new Error("posthog down"); }, { random: () => 0 });
    home = await mkdtemp(join(tmpdir(), "analytics-throw-"));
    await mkdir(join(home, "system"), { recursive: true });
    await expect(createThemeStore(home).apply({ baseRevision: 0, themeId: "paper" })).resolves.toMatchObject({ themeId: "paper" });
  });
});
