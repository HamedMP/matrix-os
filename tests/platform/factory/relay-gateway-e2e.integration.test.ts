/**
 * Platform relay ↔ gateway deliver, end to end in one process (spec 2730
 * "Platform pieces" 1, "Employee computer isolation"): the real platform
 * factory routes (`registerPlatformFactory`) on PGlite, the real envelope
 * signing in delivery, and per-computer gateway apps with the real gateway
 * auth middleware, deliver route, integration guard, relay client and the
 * startup secrets fetch. Fetch is wired in memory: platform → gateway by the
 * target's address, gateway → platform by URL.
 */
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FACTORY_ENVELOPE_HEADER, type FactoryRelayMessage } from "@matrix-os/contracts/factory";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { createFactoryDeliverRoute } from "../../../packages/gateway/src/factory/relay/deliver-route.js";
import { createPlatformFactoryRelay } from "../../../packages/gateway/src/factory/relay/platform-client.js";
import type { FactoryDeliverHandlers, FactoryRelay } from "../../../packages/gateway/src/factory/relay/types.js";
import { installFactoryIntegrationGuard } from "../../../packages/gateway/src/server/factory-integration-guard.js";
import { resolveFactoryStartupEnv } from "../../../packages/gateway/src/server/factory-platform-secrets.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { getFactoryMachineById } from "../../../packages/platform/src/factory/database.js";
import { registerPlatformFactory, type PlatformFactory } from "../../../packages/platform/src/factory/register.js";
import { createSubstrateRegistry } from "../../../packages/platform/src/substrates/registry.js";
import { createVpsSubstrate } from "../../../packages/platform/src/substrates/vps-substrate.js";
import {
  ADA, LIN, MAIN, SECRET, STAGE_DISPATCH, STAGE_EVENT, createFactoryPlatformDb, destroyTestPlatformDb, handleToken, insertMachine,
  relaySecretFor, runtimeHeaders, runtimeTokenFor, type MachineSpec,
} from "./fixtures.js";

const PLATFORM_URL = "https://platform.test";
const ADDRESSES: Record<string, string> = { [MAIN.machineId]: "203.0.113.10", [ADA.machineId]: "203.0.113.20", [LIN.machineId]: "203.0.113.30" };

interface Computer {
  spec: MachineSpec;
  app: Hono;
  received: Array<{ type: string; origin: string; stageRunId?: string }>;
  relay: FactoryRelay;
}

let db: PlatformDB;
let platformApp: Hono;
let platform: PlatformFactory;
const computers = new Map<string, Computer>();
const upstreamCalls: Array<{ url: string; authorization: string | null }> = [];
const savedEnv = { ...process.env };

/** A gateway for one computer: real auth middleware (its MATRIX_AUTH_TOKEN), integration guard, deliver route. */
function gatewayApp(input: { authToken: string; factory: boolean; machineId: string; relaySecret: string; handlers: FactoryDeliverHandlers }): Hono {
  const app = new Hono();
  installFactoryIntegrationGuard(app, input.factory ? { MATRIX_PROVISIONING_CLASS: "factory" } : {});
  app.use("*", authMiddleware(input.authToken));
  app.route("/", createFactoryDeliverRoute({
    verify: { machineId: input.machineId, secret: input.relaySecret }, role: input.factory ? "runner" : "coordinator", handlers: input.handlers, log: () => {},
  }));
  app.get("/api/integrations", (c) => c.json({ connections: ["gmail"] }));
  return app;
}

const platformFetch = ((url: string | URL | Request, init?: RequestInit) => platformApp.fetch(new Request(url, init))) as typeof fetch;

function recordingHandlers(received: Computer["received"]): FactoryDeliverHandlers {
  const record = async (message: FactoryRelayMessage, origin: { slot: string }) => {
    received.push({ type: message.type, origin: origin.slot, ...("stageRunId" in message ? { stageRunId: message.stageRunId } : {}) });
    return { status: 202, body: { accepted: true } };
  };
  return { "stage.dispatch": record, "stage.cancel": record, "stage.event": record, "employee.status": record } as FactoryDeliverHandlers;
}

beforeEach(async () => {
  db = await createFactoryPlatformDb();
  for (const spec of [MAIN, ADA, LIN]) await insertMachine(db, { ...spec, publicIPv4: ADDRESSES[spec.machineId] });
  const vps = createVpsSubstrate({ loadMachine: async () => undefined });
  platformApp = new Hono();
  platform = registerPlatformFactory(platformApp, {
    env: { PLATFORM_SECRET: SECRET }, db, substrates: createSubstrateRegistry([vps]), platformJwtSecret: "jwt-secret-for-tests-only-000000",
    legacyContainerRoutingEnabled: false, log: () => {},
    fetchUpstream: async (url, init) => {
      const headers = new Headers(init.headers);
      upstreamCalls.push({ url, authorization: headers.get("authorization") });
      const address = new URL(url).hostname;
      const target = [...computers.values()].find((computer) => ADDRESSES[computer.spec.machineId] === address);
      if (!target) throw new TypeError("fetch failed");
      return target.app.fetch(new Request(url.replace(/^https:\/\/[^/]+/, "http://gateway.local"), init));
    },
  });
  // The gateway auth middleware reads identity from process.env; keep it neutral for these apps.
  delete process.env.MATRIX_HANDLE;
  delete process.env.MATRIX_RUNTIME_SLOT;

  // The main computer predates the factory: its host env has only the handle token.
  const mainEnv = await resolveFactoryStartupEnv({
    MATRIX_RUNTIME_SLOT: "primary", MATRIX_MACHINE_ID: MAIN.machineId, PLATFORM_INTERNAL_URL: PLATFORM_URL,
    UPGRADE_TOKEN: handleToken(), MATRIX_AUTH_TOKEN: handleToken(), MATRIX_HANDLE: "alice",
  }, { fetchImpl: platformFetch, log: () => {} });
  if (mainEnv.role !== "coordinator" || !mainEnv.platform) throw new Error("main computer did not get its factory secrets");
  const mainReceived: Computer["received"] = [];
  computers.set(MAIN.machineId, {
    spec: MAIN, received: mainReceived,
    app: gatewayApp({ authToken: handleToken(), factory: false, machineId: MAIN.machineId, relaySecret: mainEnv.platform.relaySecret, handlers: recordingHandlers(mainReceived) }),
    relay: createPlatformFactoryRelay({ ...mainEnv.platform, fetchImpl: platformFetch, log: () => {} }),
  });
  for (const spec of [ADA, LIN]) {
    const received: Computer["received"] = [];
    computers.set(spec.machineId, {
      spec, received,
      app: gatewayApp({ authToken: runtimeTokenFor(spec), factory: true, machineId: spec.machineId, relaySecret: relaySecretFor(spec), handlers: recordingHandlers(received) }),
      relay: createPlatformFactoryRelay({
        platformUrl: PLATFORM_URL, runtimeToken: runtimeTokenFor(spec), machineId: spec.machineId, slot: spec.runtimeSlot, fetchImpl: platformFetch, log: () => {},
      }),
    });
  }
});

afterEach(async () => {
  platform.shutdown();
  computers.clear();
  upstreamCalls.length = 0;
  process.env = { ...savedEnv };
  await destroyTestPlatformDb(db);
});

const computer = (spec: MachineSpec) => computers.get(spec.machineId)!;

describe("platform relay to gateway deliver, end to end", () => {
  // Fault: a main computer installed before the factory cannot dispatch, or its employees' replies fail verification.
  it("carries a dispatch to the employee and its event back to the main computer that fetched its secrets at startup", async () => {
    const dispatched = await computer(MAIN).relay.send(ADA.runtimeSlot, STAGE_DISPATCH as unknown as FactoryRelayMessage);
    expect(dispatched).toEqual({ status: 202, body: { accepted: true } });
    expect(computer(ADA).received).toEqual([{ type: "stage.dispatch", origin: "primary", stageRunId: STAGE_DISPATCH.stageRunId }]);

    const event = await computer(ADA).relay.send("primary", STAGE_EVENT as unknown as FactoryRelayMessage);
    expect(event).toEqual({ status: 202, body: { accepted: true } });
    expect(computer(MAIN).received).toEqual([{ type: "stage.event", origin: ADA.runtimeSlot, stageRunId: STAGE_EVENT.stageRunId }]);

    // The platform presents each gateway's own bearer: the per-machine token to the factory computer, the handle token to the main one.
    expect(upstreamCalls.map((call) => [new URL(call.url).hostname, call.authorization])).toEqual([
      [ADDRESSES[ADA.machineId], `Bearer ${runtimeTokenFor(ADA)}`],
      [ADDRESSES[MAIN.machineId], `Bearer ${handleToken()}`],
    ]);
    expect(computer(LIN).received).toEqual([]);
  });

  // Fault: employees reach each other, send coordinator messages, or fetch coordinator secrets.
  it("applies factory-machine scope rules on the real routes", async () => {
    expect(await computer(ADA).relay.send(LIN.runtimeSlot, STAGE_EVENT as unknown as FactoryRelayMessage))
      .toEqual({ status: 403, body: { error: { code: "message_type_not_allowed" } } });
    expect(await computer(ADA).relay.send("primary", STAGE_DISPATCH as unknown as FactoryRelayMessage))
      .toEqual({ status: 403, body: { error: { code: "message_type_not_allowed" } } });
    expect(await computer(MAIN).relay.send("primary", STAGE_DISPATCH as unknown as FactoryRelayMessage))
      .toEqual({ status: 404, body: { error: { code: "relay_target_unknown" } } });
    const secrets = await platformApp.request("/internal/factory/coordinator-secrets", { method: "POST", headers: runtimeHeaders(ADA, runtimeTokenFor(ADA)), body: "{}" });
    expect(secrets.status).toBe(403);
    // A factory computer never gets the main computer's secrets by claiming its identity.
    const claimed = await platformApp.request("/internal/factory/coordinator-secrets", { method: "POST", headers: runtimeHeaders(MAIN, runtimeTokenFor(ADA)), body: "{}" });
    expect(claimed.status).toBe(401);
    expect(computer(LIN).received).toEqual([]);
    expect(computer(MAIN).received).toEqual([]);
  });

  // Fault: a captured, altered or misdirected delivery is accepted by a gateway.
  it("verifies every delivery at the gateway: replay, tampering, wrong target and missing envelope", async () => {
    let captured: { url: string; init: RequestInit; body: string } | null = null;
    const recorder = registerPlatformFactory(new Hono(), {
      env: { PLATFORM_SECRET: SECRET }, db, substrates: createSubstrateRegistry([createVpsSubstrate({ loadMachine: async () => undefined })]),
      platformJwtSecret: "jwt-secret-for-tests-only-000000", legacyContainerRoutingEnabled: false, log: () => {},
      fetchUpstream: async (url, init) => {
        captured = { url, init, body: String(init.body) };
        return computer(ADA).app.fetch(new Request("http://gateway.local/api/internal/factory/deliver", init));
      },
    });
    const target = (await getFactoryMachineById(db, ADA.machineId))!;
    expect(await recorder.delivery!.deliver(target, STAGE_DISPATCH as unknown as FactoryRelayMessage, { originSlot: "primary" })).toMatchObject({ status: 202 });
    recorder.shutdown();
    const original = captured!;
    const headers = new Headers(original.init.headers);
    const deliver = (app: Hono, body: string, init: Headers = headers) =>
      app.fetch(new Request("http://gateway.local/api/internal/factory/deliver", { method: "POST", headers: init, body }));

    const replay = await deliver(computer(ADA).app, original.body);
    expect(replay.status).toBe(401);
    expect(await replay.json()).toEqual({ error: { code: "envelope_replayed" } });

    const tampered = await deliver(computer(ADA).app, original.body.replace("Fix login", "Delete prod"));
    expect(tampered.status).toBe(401);
    expect(await tampered.json()).toEqual({ error: { code: "envelope_invalid" } });

    // ADA's envelope at LIN's gateway, with LIN's own bearer so only the envelope check decides.
    const toLin = new Headers(headers);
    toLin.set("authorization", `Bearer ${runtimeTokenFor(LIN)}`);
    const misdirected = await deliver(computer(LIN).app, original.body, toLin);
    expect(misdirected.status).toBe(401);
    expect(await misdirected.json()).toEqual({ error: { code: "envelope_wrong_target" } });

    const unsigned = new Headers(headers);
    unsigned.delete(FACTORY_ENVELOPE_HEADER);
    const missing = await deliver(computer(ADA).app, original.body, unsigned);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: { code: "envelope_missing" } });

    // The handle token is not a factory computer's bearer: its gateway auth refuses it before the envelope check.
    const handleBearer = new Headers(headers);
    handleBearer.set("authorization", `Bearer ${handleToken()}`);
    expect((await deliver(computer(ADA).app, original.body, handleBearer)).status).toBe(401);
    expect(computer(ADA).received).toHaveLength(1);
    expect(computer(LIN).received).toEqual([]);
  });

  // Fault: rotating a factory computer's epoch leaves its old runtime token and relay key usable.
  it("revokes a factory computer's relay access when its epoch rotates", async () => {
    await db.executor.updateTable("user_machines").set({ runtime_token_epoch: 2 }).where("machine_id", "=", ADA.machineId).execute();
    const stale = await computer(ADA).relay.send("primary", STAGE_EVENT as unknown as FactoryRelayMessage);
    expect(stale).toMatchObject({ status: 401 });
    // The platform now signs for ADA with the epoch-2 key, which ADA's (stale) gateway refuses.
    const dispatched = await computer(MAIN).relay.send(ADA.runtimeSlot, STAGE_DISPATCH as unknown as FactoryRelayMessage);
    expect(dispatched).toMatchObject({ status: 401 });
    expect(computer(ADA).received).toEqual([]);
    expect(computer(MAIN).received).toEqual([]);
  });

  // Fault: an agent on a factory computer reads the owner's connected accounts through its own gateway.
  it("refuses integration routes on factory computers and serves them on the main computer", async () => {
    const ask = (spec: MachineSpec, token: string) => computer(spec).app.fetch(new Request("http://gateway.local/api/integrations", {
      headers: { authorization: `Bearer ${token}` },
    }));
    expect((await ask(ADA, runtimeTokenFor(ADA))).status).toBe(403);
    expect((await ask(MAIN, handleToken())).status).toBe(200);
  });
});

vi.setConfig({ testTimeout: 30_000 });
