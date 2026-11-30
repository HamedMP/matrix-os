import { describe, expect, it, vi } from "vitest";
import {
  FACTORY_DELIVER_PATH, FACTORY_ENVELOPE_HEADER, encodeFactoryEnvelopeHeader, signFactoryEnvelope, type FactoryRelayMessage,
} from "@matrix-os/contracts/factory";
import { createFactoryDeliverDispatcher } from "../../../../packages/gateway/src/factory/relay/dispatch.js";
import { createFactoryDeliverRoute } from "../../../../packages/gateway/src/factory/relay/deliver-route.js";
import { createInMemoryFactoryRelay } from "../../../../packages/gateway/src/factory/relay/in-memory.js";
import { createPlatformFactoryRelay } from "../../../../packages/gateway/src/factory/relay/platform-client.js";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const SECRET = "ada-relay-secret";
const cancel: FactoryRelayMessage = { type: "stage.cancel", stageRunId: "stg_abcdef123456", runId: "run_abcdef123456", reason: "cancelled" };
const event: FactoryRelayMessage = {
  type: "stage.event", stageRunId: "stg_abcdef123456", runId: "run_abcdef123456", employeeId: "emp_abcdef123456", seq: 1,
  at: "2026-11-29T10:00:00.000Z", event: { kind: "accepted" },
};

describe("in-memory factory relay", () => {
  it("delivers to the registered slot over a JSON round trip and 404s unknown slots", async () => {
    const relay = createInMemoryFactoryRelay();
    const handler = vi.fn(async () => ({ status: 202, body: { ok: true } }));
    const unregister = relay.register("ada", createFactoryDeliverDispatcher({ role: "runner", handlers: { "stage.cancel": handler } }));
    expect(await relay.relay("primary").send("ada", cancel)).toEqual({ status: 202, body: { ok: true } });
    expect(handler).toHaveBeenCalledWith(cancel, { slot: "primary" });
    expect(handler.mock.calls[0]![0]).not.toBe(cancel);
    expect(await relay.relay("primary").send("lin", cancel)).toEqual({ status: 404, body: { error: { code: "relay_target_unknown" } } });
    expect(await relay.relay("primary").send("ada", event)).toEqual({ status: 403, body: { error: { code: "message_type_not_allowed" } } });
    unregister();
    expect((await relay.relay("primary").send("ada", cancel)).status).toBe(404);
  });

  it("refuses an invalid message before it reaches the handler", async () => {
    const relay = createInMemoryFactoryRelay();
    const handler = vi.fn(async () => ({ status: 200 }));
    relay.register("ada", createFactoryDeliverDispatcher({ role: "runner", handlers: { "stage.cancel": handler } }));
    expect((await relay.relay("primary").send("ada", { ...cancel, reason: "not_a_code" } as never)).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("deliver route", () => {
  const handler = vi.fn(async () => ({ status: 200, body: { ok: true, accepted: true } }));
  const app = createFactoryDeliverRoute({
    verify: { machineId: "mach_ada", secret: SECRET, now: () => NOW }, role: "runner", handlers: { "stage.cancel": handler },
    log: () => undefined,
  });
  const post = (body: string, envelope?: string) => app.request(FACTORY_DELIVER_PATH, {
    method: "POST", body, headers: { "content-type": "application/json", ...(envelope ? { [FACTORY_ENVELOPE_HEADER]: envelope } : {}) },
  });
  const sign = (body: string, overrides: Record<string, unknown> = {}) => encodeFactoryEnvelopeHeader(signFactoryEnvelope({
    targetMachineId: "mach_ada", originSlot: "primary", type: JSON.parse(body).type, body, secret: SECRET, now: NOW, ...overrides,
  }));

  it("delivers a signed message to its handler with the origin slot", async () => {
    const body = JSON.stringify(cancel);
    const response = await post(body, sign(body));
    expect([response.status, await response.json()]).toEqual([200, { ok: true, accepted: true }]);
    expect(handler).toHaveBeenLastCalledWith(cancel, { slot: "primary" });
  });

  it("rejects missing, invalid, replayed and mistyped envelopes", async () => {
    const body = JSON.stringify(cancel);
    expect(await (await post(body)).json()).toEqual({ error: { code: "envelope_missing" } });
    expect((await post(body, sign(body, { secret: "wrong" }))).status).toBe(401);
    expect(await (await post(body, sign(body, { targetMachineId: "mach_lin" }))).json()).toEqual({ error: { code: "envelope_wrong_target" } });
    const once = sign(body);
    expect((await post(body, once)).status).toBe(200);
    expect(await (await post(body, once)).json()).toEqual({ error: { code: "envelope_replayed" } });
    expect(await (await post(body, sign(body, { type: "stage.dispatch" }))).json()).toEqual({ error: { code: "envelope_invalid" } });
  });

  it("enforces the 64 KiB body limit before reading the envelope", async () => {
    const big = JSON.stringify({ ...cancel, pad: "x".repeat(70 * 1024) });
    const response = await post(big, sign(big));
    expect([response.status, await response.json()]).toEqual([413, { error: { code: "payload_too_large" } }]);
  });

  it("rejects message types the computer's role does not accept", async () => {
    const body = JSON.stringify(event);
    const response = await post(body, sign(body));
    expect([response.status, await response.json()]).toEqual([403, { error: { code: "message_type_not_allowed" } }]);
  });

  it("answers 503 when the secret is not configured", async () => {
    const unconfigured = createFactoryDeliverRoute({ verify: { machineId: "mach_ada", secret: () => null }, role: "runner", handlers: {} });
    const response = await unconfigured.request(FACTORY_DELIVER_PATH, { method: "POST", body: "{}" });
    expect(response.status).toBe(503);
  });
});

describe("platform relay client", () => {
  const clientWith = (fetchImpl: typeof fetch) => createPlatformFactoryRelay({ platformUrl: "https://api.matrix-os.com", runtimeToken: "tok", machineId: "m", slot: "primary", log: () => undefined, fetchImpl });
  // Fault detected: the gateway gave up at the platform's own deadline while the platform was still delivering, and the stage ran twice.
  it("posts with the runtime headers and a timeout past the platform's deadline, and returns the target's status", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ status: 202, body: { ok: true } }), { status: 200 }));
    const relay = createPlatformFactoryRelay({ platformUrl: "https://api.matrix-os.com", runtimeToken: "tok", machineId: "mach_main", slot: "primary", fetchImpl });
    expect(await relay.send("ada", cancel)).toEqual({ status: 202, body: { ok: true } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.matrix-os.com/internal/factory/relay");
    expect(init.headers).toMatchObject({ authorization: "Bearer tok", "x-matrix-machine-id": "mach_main", "x-matrix-runtime-slot": "primary" });
    expect(JSON.parse(init.body as string)).toEqual({ targetSlot: "ada", message: cancel, wake: false });
    expect(timeout).toHaveBeenLastCalledWith(25_000);
    await relay.send("ada", cancel, { wake: true });
    expect(timeout).toHaveBeenLastCalledWith(70_000);
    timeout.mockRestore();
  });

  it("turns network failures into dispatch_unreachable and passes platform errors through", async () => {
    const down = clientWith(vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }));
    expect(await down.send("ada", cancel)).toEqual({ status: 503, body: { error: { code: "dispatch_unreachable" } } });
    const limited = clientWith(vi.fn(async () => new Response(JSON.stringify({ error: { code: "rate_limited" } }), { status: 429 })));
    expect(await limited.send("ada", cancel)).toEqual({ status: 429, body: { error: { code: "rate_limited" } } });
  });

  // Fault detected: an oversized response was buffered whole before the 64 KiB cap, which counted characters, not bytes.
  it("caps the response at 64 KiB of bytes and cancels the stream", async () => {
    let pulls = 0, cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ pull: (c) => { pulls += 1; if (pulls > 100) c.close(); else c.enqueue(new Uint8Array(16_384)); }, cancel: () => { cancelled = true; } });
    for (const body of [stream, JSON.stringify({ status: 202, body: "\u20ac".repeat(30_000) })]) { // 2nd: < 64 Ki chars, > 64 KiB
      const relay = clientWith(vi.fn(async () => new Response(body, { status: 200 })));
      expect([await relay.send("ada", cancel), cancelled, pulls < 10]).toEqual([{ status: 502, body: { error: { code: "internal_error" } } }, true, true]);
    }
  });
});
