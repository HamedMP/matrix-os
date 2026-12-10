import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import type { MatrixOSDb } from "../../home/apps/_shared/matrix-os";
import { BridgeQueryBodySchema } from "../../packages/gateway/src/app-db-contracts";
import { createNativeAppQueryRequester } from "../../desktop/src/main/embeds/native-app-bridge";
import { createNativeAppDatabase, type NativeAppQuery } from "../../desktop/src/shared/native-app-bridge";
import { NativeAppCollaborationRequestSchema } from "../../desktop/src/shared/native-app-collaboration";
import { buildBridgeScript } from "../../shell/src/lib/os-bridge";
import { createOwnerCollaborativeAppTransport } from "../../shell/src/lib/owner-collaborative-app-transport";

const swap = { swapId: randomUUID(), chore: { id: randomUUID(), assignee: null }, withChore: { id: randomUUID(), assignee: "Other" } };

function webBridge(app: string, dispatch: (body: unknown) => unknown) {
  class Channel {
    port1 = { close: vi.fn(), onmessage: undefined as undefined | ((event: { data: unknown }) => void) };
    port2 = { reply: (data: unknown) => this.port1.onmessage?.({ data }) };
  }
  const window = {
    MatrixOS: undefined as { db: MatrixOSDb } | undefined, addEventListener: vi.fn(), parent: {
      postMessage(message: { payload: { url: string; init: RequestInit } }, _origin: string, ports: Channel["port2"][]) {
        expect(message.payload.url).toBe("/api/bridge/query");
        expect(message.payload.init.method).toBe("POST");
        ports[0].reply(dispatch(JSON.parse(String(message.payload.init.body))));
      },
    },
  };
  runInNewContext(buildBridgeScript(app), {
    window, MessageChannel: Channel, setTimeout, clearTimeout, console,
    document: { documentElement: { dataset: {} }, createElement: () => ({}), head: { appendChild: vi.fn() } },
  });
  return window.MatrixOS!.db;
}

it("keeps Web Chores conflicts recoverable and reports an older gateway as unavailable", async () => {
  const dispatch = vi.fn()
    .mockReturnValueOnce({ ok: false, status: 400 })
    .mockReturnValueOnce({ ok: true, body: { available: true } })
    .mockReturnValueOnce({ ok: true, body: { ok: false, reason: "stale" } });
  const db = webBridge("chores", dispatch);
  expect(db.mergePeople).toBeUndefined();
  await expect(db.personalWritesAvailable?.()).resolves.toBe(false);
  await expect(db.personalWritesAvailable?.()).resolves.toBe(true);
  await expect(db.acceptChoreSwap?.(swap)).resolves.toEqual({ ok: false, reason: "stale" });
  expect(dispatch).toHaveBeenLastCalledWith({ app: "chores", action: "acceptChoreSwap", ...swap });
  expect(webBridge("other-app", dispatch).personalWritesAvailable).toBeUndefined();
  expect(dispatch).toHaveBeenCalledTimes(3);
});

it("binds native actions to the registered app and accepts only typed replies", async () => {
  const fetchFn = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: "Invalid query body" }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ ok: false, reason: "stale" }))
    .mockResolvedValueOnce(Response.json({ ok: true, outcome: "already_accepted", swapId: swap.swapId }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const request = createNativeAppQueryRequester({ getGatewayOrigin: () => "https://gateway.test", getToken: () => "synthetic", fetchFn });
  const db = createNativeAppDatabase((query) => request("chores", query));
  const change = vi.fn();
  db.onChange("swaps", change);
  await expect(db.personalWritesAvailable()).resolves.toBe(false);
  await expect(db.acceptChoreSwap(swap)).resolves.toEqual({ ok: false, reason: "stale" });
  await expect(db.acceptChoreSwap(swap)).resolves.toEqual({ ok: true, outcome: "already_accepted", swapId: swap.swapId });
  await expect(db.acceptChoreSwap(swap)).rejects.toThrow("invalid database response");
  await expect(request("brain-people", { action: "acceptChoreSwap", ...swap })).rejects.toThrow("Personal writes unavailable");
  expect(fetchFn).toHaveBeenCalledTimes(4);
  expect(change).not.toHaveBeenCalled();
  const [url, init] = fetchFn.mock.calls[1]!;
  expect(url).toBe("https://gateway.test/api/bridge/query");
  expect(JSON.parse(String(init?.body))).toEqual({ app: "chores", action: "acceptChoreSwap", ...swap });
});

it("keeps Birthdays raw snapshots and recoverable replies intact through Web and Electron", async () => {
  const input = { dateId: randomUUID(), expected: null, next: ["Book"] };
  const body = { app: "birthdays", action: "updateBirthdayGiftIdeas", ...input };
  const dispatch = vi.fn()
    .mockReturnValueOnce({ ok: false, status: 400 })
    .mockReturnValueOnce({ ok: true, body: { ok: false, reason: "missing" } });
  const web = webBridge("birthdays", dispatch);
  await expect(web.personalWritesAvailable?.()).resolves.toBe(false);
  await expect(web.updateBirthdayGiftIdeas?.(input)).resolves.toEqual({ ok: false, reason: "missing" });
  expect(dispatch).toHaveBeenLastCalledWith(body);

  const fetchFn = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ok: false, reason: "stale" }))
    .mockResolvedValueOnce(Response.json({ ok: true, giftIdeas: ["Book"] }));
  const request = createNativeAppQueryRequester({ getGatewayOrigin: () => "https://gateway.test", getToken: () => "synthetic", fetchFn });
  const db = createNativeAppDatabase((query) => request("birthdays", query));
  const notify = vi.fn();
  db.onChange("dates", notify);
  await expect(db.updateBirthdayGiftIdeas(input)).resolves.toEqual({ ok: false, reason: "stale" });
  expect(notify).not.toHaveBeenCalled();
  await expect(db.updateBirthdayGiftIdeas(input)).resolves.toEqual({ ok: true, giftIdeas: ["Book"] });
  expect(notify).toHaveBeenCalledExactlyOnceWith({ table: "dates" });
  expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toEqual(body);
  await expect(request("chores", { action: "updateBirthdayGiftIdeas", ...input })).rejects.toThrow("Personal writes unavailable");
});

it("keeps the personal actions outside all collaboration transports, including legacy fallback", async () => {
  const action: NativeAppQuery = { action: "acceptChoreSwap", ...swap };
  expect(BridgeQueryBodySchema.safeParse({ ...action, app: "chores" }).success).toBe(false);
  expect(NativeAppCollaborationRequestSchema.safeParse({
    kind: "mutate", action, scopeId: null, clientRequestId: randomUUID(), expectedRevision: "0",
  }).success).toBe(false);
  expect(NativeAppCollaborationRequestSchema.safeParse({ kind: "query", action }).success).toBe(false);
  const get = vi.fn();
  const legacyRequest = vi.fn();
  const transport = createOwnerCollaborativeAppTransport({
    appId: "chores", api: { get, direct: { request: vi.fn(), subscribeEvents: vi.fn() } },
    legacyRequest, onChanged: vi.fn(),
  });
  await expect(transport.mutate(action, "0")).rejects.toThrow();
  await expect(transport.query(action)).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
  expect(legacyRequest).not.toHaveBeenCalled();
});
