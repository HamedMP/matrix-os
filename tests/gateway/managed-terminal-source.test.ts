import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createManagedTerminalBroker, createManagedTerminalPickerRoutes } from "../../packages/gateway/src/chat/managed-terminal-source.js";
import { createHerdrChatTerminalRoute } from "../../packages/gateway/src/chat/herdr-terminal-route.js";
import { MATRIX_MCP_RUN_CONTEXT_KEY } from "../../packages/gateway/src/chat/matrix-mcp-launch.js";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { createManagedTerminalVerifier } from "@matrix-os/contracts/managed-terminal-proof";
import type { RequestPrincipal } from "../../packages/gateway/src/request-principal.js";

const ownerId = "user_test";
const identity = { machineId: "origin", ownerId, runtimeSlot: "dev" };
const tabId = "tt_" + "a".repeat(32);
const revision = "b".repeat(64);
const token = "ab".repeat(32);
const authority = { proof: "test." + "a".repeat(64), clientRequestId: "managed_test_turn", bodyDigest: "9".repeat(64) };

function fixture() {
  const verify = createManagedTerminalVerifier({ direction: "source" });
  const calls: unknown[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const raw = String(init?.body);
    expect(verify(new Request(url, init), token, raw)).not.toBeNull();
    const body = JSON.parse(raw);
    expect(body.source).toEqual(identity);
    calls.push(body.request);
    if (body.request.kind === "computers") {
      return Response.json({ computers: [{ machineId: "target", name: "QA Computer", runtimeSlot: "test" }], partial: false });
    }
    if (body.request.kind === "terminals") {
      return Response.json({ status: "ready", available: true, sessions: [
        { id: "t1", tabId, title: "eng495-worktree", status: "idle", revision },
      ] });
    }
    return Response.json({ result: { screen: "ENG495 EXIT=0", history: "", lines: 0 } });
  });
  const broker = createManagedTerminalBroker({ origin: "https://platform.test", identity, token, fetch });
  return { broker, calls, fetch };
}

function chatTerminalApp(broker: ReturnType<typeof createManagedTerminalBroker>, workspaceId: string, signal: AbortSignal, actorId: () => string = () => ownerId) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, {
      actorId: actorId(), runId: "run_a", scope: "chat_herdr", herdr: {
        chatId: "chat_a", worktreeId: "wt_a", executionRoot: "/source/checkout",
        ref: { workspaceId, tabId }, revision, authority, signal,
      },
    } as never);
    await next();
  });
  app.route("/", createHerdrChatTerminalRoute(null, { lastInputAt: () => undefined } as never, null, broker));
  return app;
}

describe("managed terminal control source", () => {
  it("lists target terminals for the exact runtime owner, without opening a run", async () => {
    const { broker, calls } = fixture();
    let principal = { source: "jwt", userId: "someone-else" } satisfies RequestPrincipal;
    const app = createManagedTerminalPickerRoutes({ broker, principal: () => principal, ownerIds: [ownerId] });
    expect((await app.request("/")).status).toBe(404);
    expect(calls).toEqual([]);
    principal = { ...principal, userId: ownerId };
    const list = await (await app.request("/")).json();
    expect(list.computers[0]).toMatchObject({ name: "QA Computer", workspaceId: expect.stringMatching(/^tws_6d6774/) });
    expect((await (await app.request("/?machine=target")).json()).sessions[0].revision).toBe(revision);
    expect(calls).toEqual([{ kind: "computers" }, { kind: "terminals", targetMachineId: "target" }]);
  });

  it("only sends the registered run target with no paired desktop and discards replies after Stop", async () => {
    const { broker, calls } = fixture();
    const [peer] = (await broker.computers()).computers;
    const stopped = new AbortController();
    let actorId = ownerId;
    const app = chatTerminalApp(broker, peer!.workspaceId, stopped.signal, () => actorId);
    const read = () => app.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "read", lines: 30 }),
    });
    const result = await read();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ runId: "run_a", result: { screen: "ENG495 EXIT=0" } });
    expect(calls.at(-1)).toEqual({
      kind: "action", targetMachineId: "target", chatId: "chat_a", runId: "run_a", worktreeId: "wt_a",
      ref: { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId }, revision, authority, action: { action: "read", lines: 30 },
    });
    actorId = "unknown";
    expect((await read()).status).toBe(403);
    actorId = ownerId;
    stopped.abort();
    expect((await read()).status).toBe(403);
    expect(calls.filter(call => (call as { kind: string }).kind === "action")).toHaveLength(1);
  });

  it("does not dispatch input when the tool request is canceled during computer lookup", async () => {
    const { broker, calls, fetch } = fixture();
    const [peer] = (await broker.computers()).computers;
    const app = chatTerminalApp(broker, peer!.workspaceId, new AbortController().signal);
    const lookupStarted = Promise.withResolvers<void>();
    const lookupResponse = Promise.withResolvers<Response>();
    fetch.mockImplementationOnce(() => {
      lookupStarted.resolve();
      return lookupResponse.promise;
    });

    const request = new AbortController();
    const turn = app.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "send", text: "cancelled input" }),
      signal: request.signal,
    });
    await lookupStarted.promise;
    request.abort();
    lookupResponse.resolve(Response.json({
      computers: [{ machineId: peer!.machineId, name: peer!.name, runtimeSlot: peer!.runtimeSlot }],
      partial: false,
    }));

    expect((await turn).status).toBe(409);
    expect(calls.filter(call => (call as { kind: string }).kind === "action")).toEqual([]);
  });

  it("shares one operation deadline between peer lookup and terminal input", async () => {
    const { broker, fetch } = fixture();
    const [peer] = (await broker.computers()).computers;
    const app = chatTerminalApp(broker, peer!.workspaceId, new AbortController().signal);
    const result = await app.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "send", text: "scoped input" }),
    });
    expect(result.status).toBe(200);
    const [, lookup, dispatch] = fetch.mock.calls;
    expect(lookup?.[1]?.signal).toBeDefined();
    expect(dispatch?.[1]?.signal).toBe(lookup?.[1]?.signal);
  });
});
