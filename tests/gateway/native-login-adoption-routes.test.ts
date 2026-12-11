import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { createNativeLoginAdoptionRoutes } from "../../packages/gateway/src/ai-providers/native-login-adoption-routes.js";
import type { NativeLoginAdoptionAttempt } from "../../packages/gateway/src/ai-providers/native-login-adoption.js";
import type { NativeLoginAdoptionResult } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../../packages/gateway/src/request-principal.js";

const path = "/provider-settings/native-login-adoption";
const target = { ownerId: "fixture-owner", machineId: "machine-laptop", runtimeSlot: "owned-02c10001" } as const;

function fixture() {
  let principal: RequestPrincipal | null = { userId: target.ownerId, source: "jwt" };
  let now = Date.parse("2026-12-11T18:40:00Z");
  const proof = vi.fn(async () => true);
  const store = {
    prepareNativeLoginAdoption: vi.fn(async () => ({ revision: 3, rows: [], candidates: [
      { harness: "claude" as const, harnessInstanceId: "harness_claude_code", proof },
      { harness: "codex" as const, harnessInstanceId: "harness_codex", proof },
    ] })),
    reconcileNativeLoginAdoption: vi.fn(async (_input: NativeLoginAdoptionAttempt): Promise<NativeLoginAdoptionResult> => ({ status: "review_required" })),
    applyNativeLoginAdoption: vi.fn(async (input: NativeLoginAdoptionAttempt): Promise<NativeLoginAdoptionResult> => input.offer ? { status: "settled", revision: 4, results: input.loginIds.map(loginId => ({ loginId, status: "adopted" })) } : { status: "review_required" }),
  };
  const app = new Hono();
  const mount = () => createNativeLoginAdoptionRoutes({ runtimeOwnerId: target.ownerId, runtimeIdentity: () => target,
    getPrincipal: () => principal, enabled: () => true, store, now: () => now });
  app.route("/", mount());
  const call = (action: "prepare" | "adopt" | "reconcile", body: object, expected: typeof target | null = target, onApp = app) => onApp.request(`${path}/${action}`, {
    method: "POST", headers: { "content-type": "application/json", ...(expected ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(expected) } : {}) }, body: JSON.stringify(body),
  });
  async function prepare() {
    const response = await call("prepare", {});
    expect(response.status).toBe(200);
    return (await response.json()).offer;
  }
  return { call, mount, store, prepare, proof, setPrincipal(value: RequestPrincipal | null) { principal = value; }, expire() { now += 121_000; } };
}

it("requires the interactive owner and exact machine and slot before any native observation", async () => {
  const f = fixture();
  expect((await f.call("prepare", {}, null)).status).toBe(400);
  expect((await f.call("prepare", {}, { ...target, machineId: "machine-main" } as typeof target)).status).toBe(409);
  f.setPrincipal({ userId: target.ownerId, source: "configured-container" });
  expect((await f.call("prepare", {})).status).toBe(403);
  f.setPrincipal({ userId: "other-owner", source: "jwt" });
  expect((await f.call("prepare", {})).status).toBe(403);
  expect(f.store.prepareNativeLoginAdoption).not.toHaveBeenCalled();
});

it("exposes only the offered IDs, verifies the explicit subset and makes one batch call", async () => {
  const f = fixture();
  const offer = await f.prepare();
  expect(offer.logins).toEqual([
    { id: expect.any(String), harness: "claude", label: "Claude" },
    { id: expect.any(String), harness: "codex", label: "Codex" },
  ]);
  expect(f.store.applyNativeLoginAdoption).not.toHaveBeenCalled();
  const body = { offerId: offer.id, loginIds: [offer.logins[0].id], idempotencyKey: "fixture-confirm" };
  expect((await f.call("adopt", { ...body, loginIds: ["55428ef1-c996-4255-8bcc-2adc7f451c1a"] })).status).toBe(409);
  expect(f.store.applyNativeLoginAdoption).not.toHaveBeenCalled();
  const response = await f.call("adopt", body);
  expect(response.status).toBe(200);
  expect(f.store.applyNativeLoginAdoption).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ offer: expect.objectContaining({ revision: 3, candidates: [expect.objectContaining({ harness: "claude", proof: f.proof })] }) }));
});

it("still asks the durable receipt store to reconcile the exact attempt after its offer expired or the route remounted", async () => {
  const f = fixture();
  const offer = await f.prepare();
  const body = { offerId: offer.id, loginIds: [offer.logins[0].id], idempotencyKey: "fixture-confirm" };
  await f.call("adopt", body);
  f.expire();
  const app = new Hono().route("/", f.mount());
  f.store.applyNativeLoginAdoption.mockResolvedValueOnce({ status: "settled", revision: 4, results: [{loginId: body.loginIds[0], status: "adopted"}] });
  const response = await f.call("adopt", body, target, app);
  expect(await response.json()).toMatchObject({ status: "settled", revision: 4 });
  const [first, second] = f.store.applyNativeLoginAdoption.mock.calls.map(([input]) => input);
  expect(second).toEqual(expect.objectContaining({ key: first?.key, payloadHash: first?.payloadHash }));
  expect(second?.offer).toBeUndefined();
});

it("reports an in-flight consent with the same key and payload without dispatching it twice", async () => {
  const f = fixture();
  const offer = await f.prepare();
  const body = { offerId: offer.id, loginIds: [offer.logins[0].id], idempotencyKey: "fixture-confirm" };
  const entered = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<NativeLoginAdoptionResult>();
  f.store.applyNativeLoginAdoption.mockImplementationOnce(async () => { entered.resolve(); return settled.promise; });
  const first = f.call("adopt", body);
  await entered.promise;
  expect((await f.call("adopt", body)).status).toBe(202);
  expect((await f.call("reconcile", body)).status).toBe(202);
  expect(f.store.reconcileNativeLoginAdoption).not.toHaveBeenCalled();
  expect((await f.call("adopt", { ...body, loginIds: [offer.logins[1].id] })).status).toBe(409);
  expect(f.store.applyNativeLoginAdoption).toHaveBeenCalledTimes(1);
  settled.resolve({ status: "settled", revision: 4, results: [{ loginId: body.loginIds[0], status: "adopted" }] });
  expect((await first).status).toBe(200);
});

it("reconciles from the durable receipt port and fences a delayed original dispatch", async () => {
  const f = fixture();
  const offer = await f.prepare();
  const body = { offerId: offer.id, loginIds: [offer.logins[0].id], idempotencyKey: "fixture-check" };
  const missing = await f.call("reconcile", body);
  expect(await missing.json()).toEqual({ status: "review_required" });
  expect(f.store.reconcileNativeLoginAdoption).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ loginIds: body.loginIds }));
  expect(f.store.applyNativeLoginAdoption).not.toHaveBeenCalled();
  const delayed = await f.call("adopt", body);
  expect(await delayed.json()).toEqual({ status: "review_required" });
  expect(f.store.applyNativeLoginAdoption).toHaveBeenLastCalledWith(expect.not.objectContaining({ offer: expect.anything() }));
});
