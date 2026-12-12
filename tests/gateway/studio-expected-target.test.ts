import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { registerChatExpectedTargetGuard, studioOwnerTargetError } from "../../packages/gateway/src/chat/expected-target.js";
import { markAuthContextReady, markDelegatedRunPrincipal, setPlatformVerifiedPrincipal, type RequestPrincipal } from "../../packages/gateway/src/request-principal.js";

const target = { ownerId: "owner", machineId: "machine", runtimeSlot: "owned-aabbccdd" };
const owner = { userId: target.ownerId, source: "jwt" } as const;

it("refuses a missing or mismatched target or noninteractive owner before any guarded operation", async () => {
  let principal: RequestPrincipal = owner;
  let delegated = false;
  let runtime = { machineId: target.machineId as string | null, runtimeSlot: target.runtimeSlot };
  const mutation = vi.fn();
  const app = new Hono().post("/guarded", c => {
    if (delegated) markDelegatedRunPrincipal(c);
    const refusal = studioOwnerTargetError(c, principal, target.ownerId, runtime);
    if (refusal) return c.json({ error: refusal });
    mutation();
    return c.json({ ok: true });
  });
  async function send(binding = target, header = true) {
    const response = await app.request("/guarded", { method: "POST",
      headers: header ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(binding) } : {} });
    return response.json();
  }
  expect(await send(target, false)).toEqual({ error: "invalid_request" });
  for (const binding of [{ ...target, ownerId: "other" }, { ...target, runtimeSlot: "primary" }, { ...target, machineId: "replacement" }]) {
    expect(await send(binding)).toEqual({ error: "conflict" });
  }
  principal = { ...owner, source: "configured-container" };
  expect(await send()).toEqual({ error: "forbidden" });
  principal = { ...owner, userId: "other" };
  expect(await send()).toEqual({ error: "forbidden" });
  principal = owner;
  delegated = true;
  expect(await send()).toEqual({ error: "forbidden" });
  delegated = false;
  runtime = { ...runtime, machineId: null };
  expect(await send()).toEqual({ error: "unavailable" });
  expect(mutation).not.toHaveBeenCalled();
  runtime = { ...runtime, machineId: target.machineId };
  expect(await send()).toEqual({ ok: true });
  expect(mutation).toHaveBeenCalledTimes(1);
});


it("fences opted-in Chat dispatch and preserves unbound legacy callers", async () => {
  vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
  try {
    const received = vi.fn();
    const app = new Hono();
    app.use("*", async (c, next) => {
      setPlatformVerifiedPrincipal(c, owner.userId);
      markAuthContextReady(c);
      await next();
    });
    registerChatExpectedTargetGuard(app, owner.userId);
    app.post("/api/chats", c => { received(); return c.json({ ok: true }); });
    app.post("/api/chats/one/messages", c => { received(); return c.json({ ok: true }); });
    const send = (path: string, binding?: typeof target) => app.request(path, { method: "POST",
      ...(binding ? { headers: { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(binding) } } : {}) });
    expect((await send("/api/chats", { ...target, machineId: "replacement" })).status).toBe(409);
    expect((await send("/api/chats/one/messages", { ...target, runtimeSlot: "primary" })).status).toBe(409);
    expect(received).not.toHaveBeenCalled();
    expect((await send("/api/chats", target)).status).toBe(200);
    expect((await send("/api/chats/one/messages")).status).toBe(200);
    expect(received).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllEnvs(); }
});
