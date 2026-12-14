import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { startDiscovery } from "../../../packages/gateway/src/startup/discovery.js";
import { createEnvDiscoveryFeatureGate } from "../../../packages/gateway/src/discovery/feature-gate.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

describe("startDiscovery", () => {
  it("fails registration without an owner id", async () => {
    await expect(startDiscovery({ kysely: null, ownerId: "", hostLabel: "x" })).rejects.toThrow("ownerId");
  });

  it("answers 503 (never 404) when the owner database is missing", async () => {
    const runtime = await startDiscovery({ kysely: null, ownerId: "o", hostLabel: "x", gate: staticGate("all") });
    const app = new Hono().route("/api/discovery", runtime.routes);
    const res = await app.request(req("/api/discovery/programmes"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
  });

  it("leaves no timers behind after close()", async () => {
    const handle = await createTestDb();
    // Discovery owns intervals. PGlite's real scheduling timeouts belong to the
    // borrowed database and should remain live until the database is destroyed.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const baseline = vi.getTimerCount();
      const runtime = await startDiscovery({ kysely: handle.db, ownerId: "o", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor });
      try {
        expect(vi.getTimerCount()).toBe(baseline + 2);
      } finally {
        await runtime.close();
      }
      expect(vi.getTimerCount()).toBe(baseline);
    } finally {
      vi.useRealTimers();
      await handle.destroy();
    }
  });

  it("reads the MATRIX_FLAGS dev override, failing closed when unset", async () => {
    expect(await createEnvDiscoveryFeatureGate({}).isEnabled("studio_v2")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "all" }).isEnabled("discover_voice")).toBe(true);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "all,-discover_voice" }).isEnabled("discover_voice")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "studio_v2, studio_v2_discover" }).isEnabled("studio_v2_discover")).toBe(true);
    // A flag is on only when its parents are.
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "studio_v2_discover,discover_voice" }).isEnabled("discover_voice")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "all,-studio_v2_discover" }).isEnabled("discover_capture")).toBe(false);
  });
});

describe("relay mount safety", () => {
  it("never answers for unrelated gateway paths, even without a database", async () => {
    const runtime = await startDiscovery({ kysely: null, ownerId: "o", hostLabel: "x", gate: staticGate("all") });
    const app = new Hono().route("/", runtime.relayRoutes);
    app.get("/api/other", (c) => c.json({ ok: true }));
    expect((await app.request(req("/api/other"))).status).toBe(200);
    expect((await app.request(req("/api/internal/discovery/respondent", { method: "POST", body: {} }))).status).toBe(503);
  });
});
