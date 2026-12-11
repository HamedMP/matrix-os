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
    vi.useFakeTimers();
    try {
      const handle = await createTestDb();
      const baseline = vi.getTimerCount();
      const runtime = await startDiscovery({ kysely: handle.db, ownerId: "o", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor });
      expect(vi.getTimerCount()).toBe(baseline + 1);
      await runtime.close();
      expect(vi.getTimerCount()).toBe(baseline);
      await handle.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the MATRIX_FLAGS dev override, failing closed when unset", async () => {
    expect(await createEnvDiscoveryFeatureGate({}).enabled("studio_v2")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "*" }).enabled("discover_voice")).toBe(true);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "*,-discover_voice" }).enabled("discover_voice")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "studio_v2, studio_v2_discover" }).enabled("studio_v2_discover")).toBe(true);
  });
});
