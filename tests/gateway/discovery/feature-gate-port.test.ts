import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEnvDiscoveryFeatureGate, createPortedDiscoveryFeatureGate, FEATURE_GATE_PORT, type PortFeatureGate } from "../../../packages/gateway/src/discovery/feature-gate.js";
import { startDiscoveryStudio } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb } from "./helpers.js";

describe("D25: Discover reads flags through WS-2's featureGate port first", () => {
  it("uses the port when present (even against MATRIX_FLAGS), the stub only when it is null, and fails closed on errors", async () => {
    const asked: string[] = [];
    let port: PortFeatureGate | null = { isEnabled: async (flag) => { asked.push(flag); return flag !== "discover_voice"; } };
    const warnings: string[] = [];
    const gate = createPortedDiscoveryFeatureGate(() => port, createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "-studio_v2_discover" }), (e) => warnings.push(e));
    expect(await gate.isEnabled("studio_v2_discover")).toBe(true);
    expect(await gate.isEnabled("discover_voice")).toBe(false);
    expect(asked).toEqual(["studio_v2_discover", "discover_voice"]);
    port = { isEnabled: async () => { throw new Error("flags down"); } };
    expect(await gate.isEnabled("studio_v2_discover")).toBe(false);
    expect(warnings).toEqual(["discovery_flag_read_failed"]);
    port = null;
    expect(await gate.isEnabled("studio_v2_discover")).toBe(false);
  });

  describe("startDiscoveryStudio", () => {
    let handle: Awaited<ReturnType<typeof createTestDb>>;
    let home: string;
    beforeEach(async () => { handle = await createTestDb(); home = await mkdtemp(join(tmpdir(), "disc-d25-")); });
    afterEach(async () => { await handle.destroy(); await rm(home, { recursive: true, force: true }); });

    async function start(env: Record<string, string>, portValue: PortFeatureGate | null) {
      const app = new Hono();
      const ports = { get: (p: { id: string }) => (p.id === FEATURE_GATE_PORT.id ? portValue : null), provide: () => undefined };
      const module = await startDiscoveryStudio({ app, env, homePath: home, kysely: handle.db, ownerId: "owner_1", ownerIds: ["owner_1"], handle: "alice", optionalPrincipal: () => ({ userId: "owner_1" }), ports } as never);
      return { app, close: () => module.close?.() };
    }

    it("serves Discover when the port says on, though MATRIX_FLAGS is empty", async () => {
      const { app, close } = await start({}, { isEnabled: async () => true });
      expect((await app.request("/api/discovery/status")).status).toBe(200);
      await close();
    });

    it("names the computer for people, never by its internal handle", async () => {
      const on = { isEnabled: async () => true };
      const plain = await start({}, on);
      const status = await (await plain.app.request("/api/discovery/status")).json() as { host: { label: string } };
      expect(status.host.label).toBe("Main computer");
      await plain.close();
      const named = await start({ MATRIX_COMPUTER_NAME: "  Finance laptop  " }, on);
      expect(((await (await named.app.request("/api/discovery/status")).json()) as { host: { label: string } }).host.label).toBe("Finance laptop");
      await named.close();
    });

    it("answers 503 when the port is absent and MATRIX_FLAGS is empty", async () => {
      const { app, close } = await start({}, null);
      expect((await app.request("/api/discovery/status")).status).toBe(503);
      await close();
    });
  });
});
