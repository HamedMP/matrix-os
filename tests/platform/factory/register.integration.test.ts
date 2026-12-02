/** registerPlatformFactory (spec 2730 D6): configured groups mount their routes; the rest answer 503 factory_unavailable once-logged. */
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomerVpsConfig } from "../../../packages/platform/src/customer-vps-config.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { registerPlatformFactory } from "../../../packages/platform/src/factory/register.js";
import { createSubstrateRegistry } from "../../../packages/platform/src/substrates/registry.js";
import {
  ADA, MAIN, SECRET, STAGE_EVENT, createFactoryPlatformDb, destroyTestPlatformDb, flagAccess, insertMachine, runtimeHeaders, runtimeTokenFor,
} from "./fixtures.js";

let db: PlatformDB | undefined;
afterEach(async () => destroyTestPlatformDb(db));

describe("registerPlatformFactory", () => {
  // Fault: missing config silently 404s (looks like missing data) or the relay mounts without its secret.
  it("answers factory_unavailable for unconfigured groups and logs each once", async () => {
    db = await createFactoryPlatformDb();
    const log = vi.fn();
    const app = new Hono();
    const factory = registerPlatformFactory(app, {
      env: {}, db, substrates: createSubstrateRegistry([]), platformJwtSecret: "", legacyContainerRoutingEnabled: false, log,
    });
    expect(factory.delivery).toBeNull();
    for (const path of ["/internal/factory/relay", "/internal/factory/github-token", "/webhooks/factory/github", "/api/auth/factory/computers"]) {
      for (let i = 0; i < 2; i += 1) {
        const response = await app.request(path, { method: "POST" });
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: { code: "factory_unavailable" } });
      }
    }
    expect(log).toHaveBeenCalledTimes(3);
  });

  // Fault: with the platform secret set the relay still answers 503.
  it("mounts the relay when the platform secret is present", async () => {
    db = await createFactoryPlatformDb();
    await insertMachine(db, MAIN);
    await insertMachine(db, ADA);
    const app = new Hono();
    const fetchUpstream = vi.fn(async () => new Response(null, { status: 202 }));
    const factory = registerPlatformFactory(app, {
      env: { PLATFORM_SECRET: SECRET }, db, platformJwtSecret: "", legacyContainerRoutingEnabled: false, log: () => {}, fetchUpstream,
      substrates: createSubstrateRegistry([{
        kind: "vps", startsOnDemand: false, ensureRunning: async () => ({ state: "running" }),
        resolveUpstream: () => ({ url: "https://203.0.113.10:443/api/internal/factory/deliver", hostHeader: "x" }),
      }]),
    });
    const response = await app.request("/internal/factory/relay", {
      method: "POST", headers: runtimeHeaders(ADA, runtimeTokenFor(ADA)), body: JSON.stringify({ targetSlot: "primary", message: STAGE_EVENT }),
    });
    expect(await response.json()).toEqual({ status: 202 });
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
    expect((await app.request("/internal/factory/github-token", { method: "POST" })).status).toBe(503);
    factory.shutdown();
  });

  // Fault: with FACTORY_ENABLED=false (only PLATFORM_SECRET bound) a flag-enabled owner can still hire paid factory computers.
  it("keeps hiring off and denies access until the factory capability is installed", async () => {
    db = await createFactoryPlatformDb();
    const app = new Hono();
    const dispatch = vi.fn(async () => {});
    const factory = registerPlatformFactory(app, {
      env: { PLATFORM_SECRET: SECRET }, db, substrates: createSubstrateRegistry([]), platformJwtSecret: "", legacyContainerRoutingEnabled: false,
      log: () => {}, access: flagAccess(["user_owner"]), authenticate: async () => ({ clerkUserId: "user_owner" }),
      customerVps: { config: {} as CustomerVpsConfig, dispatch },
    });
    const hire = await app.request("/api/auth/factory/computers", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(hire.status).toBe(503);
    expect(await hire.json()).toEqual({ error: { code: "factory_unavailable" } });
    expect(await factory.access.allowed("user_owner")).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    factory.shutdown();
  });
});
