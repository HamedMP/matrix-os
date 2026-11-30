/**
 * Platform factory relay (spec 2730 D3): runtime token, same owner,
 * coordinator ↔ employee only with per-direction types, 64 KiB body,
 * 120/min per machine, signed delivery with the target's secret, no body logs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FACTORY_ENVELOPE_HEADER, createFactoryNonceCache, decodeFactoryEnvelopeHeader, verifyFactoryEnvelope,
} from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { getFactoryMachineById, type FactoryMachineRow } from "../../../packages/platform/src/factory/database.js";
import { createFactoryMachineDelivery, MAX_FACTORY_WAKE_WAITS, type FactoryMachineDelivery } from "../../../packages/platform/src/factory/delivery.js";
import { createFactoryRateLimiter, createFactoryRelayRoutes } from "../../../packages/platform/src/factory/relay-routes.js";
import { createSubstrateRegistry } from "../../../packages/platform/src/substrates/registry.js";
import { createVpsSubstrate } from "../../../packages/platform/src/substrates/vps-substrate.js";
import type { RuntimeSubstrate } from "../../../packages/platform/src/substrates/types.js";
import {
  ADA, EXTRA, LIN, MAIN, OTHER_OWNER_EMP, SECRET, STAGE_DISPATCH, STAGE_EVENT, createFactoryPlatformDb, destroyTestPlatformDb,
  handleToken, insertMachine, relaySecretFor, runtimeHeaders, runtimeTokenFor, type MachineSpec,
} from "./fixtures.js";

let db: PlatformDB;
beforeEach(async () => {
  db = await createFactoryPlatformDb();
  for (const machine of [MAIN, ADA, LIN, EXTRA, OTHER_OWNER_EMP]) await insertMachine(db, machine);
});
afterEach(async () => destroyTestPlatformDb(db));

function fakeDelivery() {
  const calls: Array<{ target: FactoryMachineRow; type: string; originSlot: string; wake?: boolean }> = [];
  const delivery: FactoryMachineDelivery = {
    pendingWakes: 0,
    async deliver(target, message, options) {
      calls.push({ target, type: message.type, originSlot: options.originSlot, wake: options.wake });
      return { status: 202, body: { accepted: true } };
    },
  };
  return { delivery, calls };
}

function relay(app: ReturnType<typeof createFactoryRelayRoutes>["app"], from: MachineSpec, body: unknown, token = runtimeTokenFor(from)) {
  return app.request("/internal/factory/relay", {
    method: "POST", headers: runtimeHeaders(from, token), body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("relay auth and routing rules", () => {
  // Fault: a factory computer authenticates with the handle token, or a forged/missing token relays.
  it("accepts only the right runtime token for the origin machine", async () => {
    const { delivery, calls } = fakeDelivery();
    const { app } = createFactoryRelayRoutes({ db, platformSecret: SECRET, delivery });
    const event = { targetSlot: "primary", message: STAGE_EVENT };
    expect((await relay(app, ADA, event, handleToken())).status).toBe(401);
    expect((await relay(app, ADA, event, runtimeTokenFor(LIN))).status).toBe(401);
    expect((await relay(app, ADA, event, runtimeTokenFor({ ...ADA, epoch: 2 }))).status).toBe(401);
    expect((await app.request("/internal/factory/relay", { method: "POST", body: "{}" })).status).toBe(400);
    expect(calls).toHaveLength(0);
    const ok = await relay(app, ADA, event);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: 202, body: { accepted: true } });
    // The handle token cannot prove the main computer while another computer (EXTRA) holds it too.
    expect((await relay(app, MAIN, { targetSlot: "f-ada", message: STAGE_DISPATCH }, handleToken())).status).toBe(401);
    expect((await relay(app, MAIN, { targetSlot: "f-ada", message: STAGE_DISPATCH })).status).toBe(200);
    await db.executor.updateTable("user_machines").set({ deleted_at: "2026-11-29T00:00:00Z" }).where("machine_id", "=", EXTRA.machineId).execute();
    expect((await relay(app, MAIN, { targetSlot: "f-ada", message: STAGE_DISPATCH }, handleToken())).status).toBe(200);
    expect(calls.map((call) => [call.originSlot, call.target.runtimeSlot, call.type])).toEqual([
      ["f-ada", "primary", "stage.event"], ["primary", "f-ada", "stage.dispatch"], ["primary", "f-ada", "stage.dispatch"],
    ]);
  });

  // Fault: employees talk to each other, send coordinator commands, or reach another owner's computer.
  it("relays coordinator ↔ employee only, with each direction's types, inside one owner", async () => {
    const { delivery, calls } = fakeDelivery();
    const { app } = createFactoryRelayRoutes({ db, platformSecret: SECRET, delivery });
    const expectCode = async (response: Response, status: number, code: string) => {
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: { code } });
    };
    await expectCode(await relay(app, ADA, { targetSlot: "f-lin", message: STAGE_EVENT }), 403, "message_type_not_allowed");
    await expectCode(await relay(app, ADA, { targetSlot: "primary", message: STAGE_DISPATCH }), 403, "message_type_not_allowed");
    await expectCode(await relay(app, MAIN, { targetSlot: "f-ada", message: STAGE_EVENT }), 403, "message_type_not_allowed");
    await expectCode(await relay(app, MAIN, { targetSlot: "extra", message: STAGE_DISPATCH }), 403, "message_type_not_allowed");
    await expectCode(await relay(app, MAIN, { targetSlot: "f-bob", message: STAGE_DISPATCH }), 404, "relay_target_unknown");
    await expectCode(await relay(app, MAIN, { targetSlot: "primary", message: STAGE_DISPATCH }), 404, "relay_target_unknown");
    const providerEvent = { type: "github.event", deliveryId: "d1", event: "pull_request", repo: "HamedMP/matrix-os", receivedAt: STAGE_EVENT.at, payload: {} };
    await expectCode(await relay(app, ADA, { targetSlot: "primary", message: providerEvent }), 403, "message_type_not_allowed");
    // A non-factory secondary computer takes no part in the factory.
    expect((await relay(app, EXTRA, { targetSlot: "f-ada", message: STAGE_DISPATCH }, handleToken())).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  // Fault: an oversize or malformed message reaches a gateway.
  it("rejects bodies over 64 KiB and unknown message types", async () => {
    const { delivery, calls } = fakeDelivery();
    const { app } = createFactoryRelayRoutes({ db, platformSecret: SECRET, delivery });
    const big = { targetSlot: "f-ada", message: { ...STAGE_DISPATCH, threadDigest: "x".repeat(70 * 1024) } };
    expect((await relay(app, MAIN, big)).status).toBe(413);
    expect((await relay(app, MAIN, { targetSlot: "f-ada", message: { type: "shell.exec" } })).status).toBe(400);
    expect((await relay(app, MAIN, "not json")).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  // Fault: a looping coordinator floods an employee, or the limiter grows without bound.
  it("limits each origin machine to 120 relays per minute with a bounded key set", async () => {
    const { delivery } = fakeDelivery();
    let clock = 1_000_000;
    const { app } = createFactoryRelayRoutes({ db, platformSecret: SECRET, delivery, now: () => clock });
    const body = { targetSlot: "f-ada", message: STAGE_DISPATCH };
    for (let i = 0; i < 120; i += 1) expect((await relay(app, MAIN, body)).status).toBe(200);
    const limited = await relay(app, MAIN, body);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await relay(app, ADA, { targetSlot: "primary", message: STAGE_EVENT })).status).toBe(200);
    clock += 60_000;
    expect((await relay(app, MAIN, body)).status).toBe(200);
    const limiter = createFactoryRateLimiter({ limit: 1, maxKeys: 3 });
    for (const key of ["a", "b", "c", "d"]) limiter.take(key, 0);
    expect(limiter.size).toBe(3);
    expect(limiter.take("a", 1)).toBe(true);
  });
});

describe("signed delivery", () => {
  function substrates(overrides: Partial<RuntimeSubstrate> = {}) {
    const vps = createVpsSubstrate({ loadMachine: async () => undefined });
    return createSubstrateRegistry([{ ...vps, ...overrides }]);
  }

  // Fault: the envelope is signed with the wrong key, so the target refuses it, or the body is logged.
  it("signs with the target's relay secret, sends its bearer and a deadline, and logs no body", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const log = vi.fn();
    const delivery = createFactoryMachineDelivery({ db,
      platformSecret: SECRET, substrates: substrates(), loadMachine: (id) => getFactoryMachineById(db, id), log,
      fetchUpstream: async (url, init) => {
        requests.push({ url, init });
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      },
    });
    const { app } = createFactoryRelayRoutes({ db, platformSecret: SECRET, delivery, log });
    const response = await relay(app, MAIN, { targetSlot: "f-ada", message: STAGE_DISPATCH });
    expect(await response.json()).toEqual({ status: 202, body: { ok: true } });
    const [{ url, init }] = requests;
    expect(url).toBe("https://203.0.113.10:443/api/internal/factory/deliver");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${runtimeTokenFor(ADA)}`);
    const verified = verifyFactoryEnvelope(
      decodeFactoryEnvelopeHeader(headers.get(FACTORY_ENVELOPE_HEADER)), String(init.body), relaySecretFor(ADA), Date.now(),
      createFactoryNonceCache(), { targetMachineId: ADA.machineId },
    );
    expect(verified).toMatchObject({ ok: true, envelope: { originSlot: "primary", type: "stage.dispatch" } });
    expect(verifyFactoryEnvelope(decodeFactoryEnvelopeHeader(headers.get(FACTORY_ENVELOPE_HEADER)), String(init.body), relaySecretFor(LIN), Date.now(), createFactoryNonceCache(), { targetMachineId: ADA.machineId }).ok).toBe(false);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret card text");
  });

  // Fault: a sleeping target is never woken, or a failed wake hangs the relay; wake waits are unbounded.
  it("wakes a stopped target, reloads its address, and refuses when the wake fails", async () => {
    await db.executor.updateTable("user_machines").set({ status: "stopped", public_ipv4: null }).where("machine_id", "=", ADA.machineId).execute();
    const ensureRunning = vi.fn(async () => {
      await db.executor.updateTable("user_machines").set({ status: "running", public_ipv4: "203.0.113.20" }).where("machine_id", "=", ADA.machineId).execute();
      return { state: "running" as const };
    });
    const fetchUpstream = vi.fn(async () => new Response(null, { status: 202 }));
    const delivery = createFactoryMachineDelivery({ db,
      platformSecret: SECRET, substrates: substrates({ ensureRunning }), loadMachine: (id) => getFactoryMachineById(db, id), fetchUpstream,
    });
    const target = (await getFactoryMachineById(db, ADA.machineId))!;
    expect(await delivery.deliver(target, STAGE_DISPATCH as never, { originSlot: "primary" })).toMatchObject({ status: 503 });
    expect(await delivery.deliver(target, STAGE_DISPATCH as never, { originSlot: "primary", wake: true })).toEqual({ status: 202 });
    expect(fetchUpstream).toHaveBeenCalledWith("https://203.0.113.20:443/api/internal/factory/deliver", expect.anything(), expect.objectContaining({ url: "https://203.0.113.20:443/api/internal/factory/deliver" }));

    const failing = createFactoryMachineDelivery({ db,
      platformSecret: SECRET, loadMachine: (id) => getFactoryMachineById(db, id), fetchUpstream,
      substrates: substrates({ ensureRunning: async () => ({ state: "failed", code: "needs_recovery" }) }),
    });
    expect(await failing.deliver({ ...target, status: "stopped" }, STAGE_DISPATCH as never, { originSlot: "primary", wake: true }))
      .toEqual({ status: 503, body: { error: { code: "dispatch_unreachable" } } });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = createFactoryMachineDelivery({ db,
      platformSecret: SECRET, loadMachine: (id) => getFactoryMachineById(db, id), fetchUpstream,
      substrates: substrates({ ensureRunning: async () => { await gate; return { state: "failed", code: "start_timeout" }; } }),
    });
    const stopped = { ...target, status: "stopped" };
    const waits = Array.from({ length: MAX_FACTORY_WAKE_WAITS }, () => slow.deliver(stopped, STAGE_DISPATCH as never, { originSlot: "primary", wake: true }));
    await vi.waitFor(() => expect(slow.pendingWakes).toBe(MAX_FACTORY_WAKE_WAITS));
    expect(await slow.deliver(stopped, STAGE_DISPATCH as never, { originSlot: "primary", wake: true })).toMatchObject({ status: 503 });
    release();
    await Promise.all(waits);
    expect(slow.pendingWakes).toBe(0);
  });

  // Fault: an unreachable gateway throws through the relay instead of a stable code.
  it("maps network failures and oversize answers to stable codes", async () => {
    const target = (await getFactoryMachineById(db, ADA.machineId))!;
    const throwing = createFactoryMachineDelivery({ db,
      platformSecret: SECRET, substrates: substrates(), loadMachine: async () => undefined, log: () => {},
      fetchUpstream: async () => { throw new DOMException("timed out", "TimeoutError"); },
    });
    expect(await throwing.deliver(target, STAGE_DISPATCH as never, { originSlot: "primary" }))
      .toEqual({ status: 503, body: { error: { code: "dispatch_unreachable" } } });
    const huge = createFactoryMachineDelivery({ db,
      platformSecret: SECRET, substrates: substrates(), loadMachine: async () => undefined,
      fetchUpstream: async () => new Response("x".repeat(70 * 1024), { status: 200 }),
    });
    expect(await huge.deliver(target, STAGE_DISPATCH as never, { originSlot: "primary" })).toMatchObject({ status: 502 });
  });
});
