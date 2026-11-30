/**
 * Factory runtime token scope (spec 2730 D2). A factory computer's bearer
 * works for the relay (and the GitHub token and lifecycle routes), while the
 * real integrations proxy and internal sync's handle-wide scope refuse it.
 */
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { createFactoryRelayRoutes } from "../../../packages/platform/src/factory/relay-routes.js";
import { authenticateFactoryRuntime } from "../../../packages/platform/src/factory/runtime-auth.js";
import { registerInternalIntegrationRoutes } from "../../../packages/platform/src/internal-integration-route-registration.js";
import { createInternalSyncRoutes } from "../../../packages/platform/src/internal-sync-routes.js";
import {
  ADA, MAIN, SECRET, STAGE_EVENT, createFactoryPlatformDb, destroyTestPlatformDb, handleToken, insertMachine, runtimeHeaders,
  runtimeTokenFor,
} from "./fixtures.js";

let db: PlatformDB;
beforeEach(async () => {
  db = await createFactoryPlatformDb();
  await insertMachine(db, MAIN);
  await insertMachine(db, ADA);
});
afterEach(async () => destroyTestPlatformDb(db));

describe("factory runtime token scope", () => {
  // Fault: an employee computer opens the owner's integrations with its own bearer.
  it("is refused by the integrations proxy, which still serves the main computer", async () => {
    const backend = new Hono();
    const reached = vi.fn();
    backend.get("/probe", (c) => { reached(); return c.json({ ok: true }); });
    const app = new Hono();
    registerInternalIntegrationRoutes(app, { db, platformSecret: SECRET, internalIntegrationRoutes: backend });
    const path = "/internal/containers/alice/integrations/probe";
    for (const headers of [
      { authorization: `Bearer ${runtimeTokenFor(ADA)}` },
      runtimeHeaders(ADA, runtimeTokenFor(ADA)),
    ]) {
      expect((await app.request(path, { headers })).status).toBe(401);
    }
    expect(reached).not.toHaveBeenCalled();
    expect((await app.request(path, { headers: { authorization: `Bearer ${handleToken()}` } })).status).toBe(200);
  });

  // Fault: an employee computer reads or writes the owner's whole sync namespace.
  it("is refused by internal sync's handle-wide scope", async () => {
    const r2 = { getPresignedGetUrl: vi.fn(async () => "https://r2.example/x") };
    const app = new Hono();
    app.route("/internal/containers/:handle/sync", createInternalSyncRoutes({ db, r2: r2 as never, platformSecret: SECRET, r2PrefixRoot: "matrixos-sync" }));
    const response = await app.request("/internal/containers/alice/sync/presign/get", {
      method: "POST",
      headers: { authorization: `Bearer ${runtimeTokenFor(ADA)}`, "content-type": "application/json" },
      body: JSON.stringify({ key: "matrixos-sync/user_owner/files/a.txt" }),
    });
    expect(response.status).toBe(401);
    expect(r2.getPresignedGetUrl).not.toHaveBeenCalled();
  });

  // Fault: the same bearer is refused where it must work, or opens main-only factory routes.
  it("works for the relay and is refused for main-only factory routes", async () => {
    const deliver = vi.fn(async () => ({ status: 202 }));
    const { app } = createFactoryRelayRoutes({ db, platformSecret: SECRET, delivery: { pendingWakes: 0, deliver } });
    const relayed = await app.request("/internal/factory/relay", {
      method: "POST", headers: runtimeHeaders(ADA, runtimeTokenFor(ADA)), body: JSON.stringify({ targetSlot: "primary", message: STAGE_EVENT }),
    });
    expect(relayed.status).toBe(200);
    const headers = { authorization: `Bearer ${runtimeTokenFor(ADA)}`, machineId: ADA.machineId, runtimeSlot: ADA.runtimeSlot };
    for (const route of ["github-token", "lifecycle"] as const) {
      expect(await authenticateFactoryRuntime({ db, platformSecret: SECRET, route, ...headers })).toMatchObject({ ok: true, role: "employee" });
    }
    for (const route of ["linear-activity", "slack-post", "slack-react", "integrations"] as const) {
      expect(await authenticateFactoryRuntime({ db, platformSecret: SECRET, route, ...headers })).toEqual({ ok: false, status: 403, code: "forbidden" });
    }
  });
});
