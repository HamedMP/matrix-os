import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createManagedTerminalBroker, createManagedTerminalPickerRoutes, managedTerminalBrokerFromEnv } from "../../packages/gateway/src/chat/managed-terminal-source.js";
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
const CANARY_TIME = 1_789_000_000_000;
const PLATFORM_RUN_ORIGIN = "https://matrix-platform-jqxkjdhtkq-ey.a.run.app";
const PLATFORM_ALIAS = "https://api.matrix-os.com";
const CANDIDATE_ORIGIN = "https://tc-3d3be9935ca4---matrix-platform-jqxkjdhtkq-ey.a.run.app";
const PREVIEW_HANDLE = "pv-3946-4a4479c6";
const previewEnvironment = (platformOrigin = PLATFORM_ALIAS) => ({
  MATRIX_MANAGED_TERMINAL_CONTROL_ENABLED: "1",
  MATRIX_PREVIEW_RUNTIME: "true",
  MATRIX_COLLABORATION_DISABLED: "1",
  MATRIX_HANDLE: PREVIEW_HANDLE,
  MATRIX_RUNTIME_SLOT: PREVIEW_HANDLE,
  MATRIX_CLERK_USER_ID: ownerId,
  MATRIX_USER_ID: ownerId,
  MATRIX_MACHINE_ID: "174591b5-5655-4cd9-a3b8-b4243bc7c861",
  MATRIX_RUNTIME_TOKEN_EPOCH: "1",
  MATRIX_SYNC_RUNTIME_TOKEN: token,
  PLATFORM_INTERNAL_URL: platformOrigin,
  MATRIX_UPDATE_MANIFEST_BASE_URL: platformOrigin + "/private-preview-updates/" + PREVIEW_HANDLE,
});
const candidateOverrides = {
  MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: CANDIDATE_ORIGIN,
  MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_EXPIRES_AT: String(CANARY_TIME + 60_000),
};
const candidateComputers = () => Response.json({ computers: [
  { machineId: "target", name: "Separate Preview", runtimeSlot: "pv-3795-11111111" },
], partial: false });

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
  it.each([PLATFORM_ALIAS, PLATFORM_RUN_ORIGIN])("can route only broker traffic to an unexpired tag of the provisioned Platform from %s", async (platformOrigin) => {
    const verify = createManagedTerminalVerifier({ direction: "source" });
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const raw = String(init?.body);
      expect(new URL(String(url)).origin).toBe(CANDIDATE_ORIGIN);
      expect(verify(new Request(url, init), token, raw)).not.toBeNull();
      expect(JSON.parse(raw).source).toEqual({ ownerId, runtimeSlot: PREVIEW_HANDLE, machineId: previewEnvironment().MATRIX_MACHINE_ID });
      expect(init?.redirect).toBe("error");
      return candidateComputers();
    });
    const env = { ...previewEnvironment(platformOrigin), ...candidateOverrides };
    const broker = managedTerminalBrokerFromEnv(env, { now: () => CANARY_TIME, fetch });
    expect((await broker?.computers())?.computers[0]?.machineId).toBe("target");
    expect(env.PLATFORM_INTERNAL_URL).toBe(platformOrigin);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps ordinary untagged Preview broker traffic on the existing Platform origin", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async url => {
      expect(new URL(String(url)).origin).toBe(PLATFORM_ALIAS);
      return candidateComputers();
    });
    const broker = managedTerminalBrokerFromEnv(previewEnvironment(), { fetch });
    await broker?.computers();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { MATRIX_MANAGED_TERMINAL_CONTROL_ENABLED: "0" },
    { MATRIX_SELF_HOSTED: "1" },
    { MATRIX_COLLABORATION_DISABLED: "0" },
    { MATRIX_USER_ID: "foreign_owner" },
    { MATRIX_RUNTIME_SLOT: "primary", MATRIX_HANDLE: "main", MATRIX_PREVIEW_RUNTIME: "false" },
    { PLATFORM_INTERNAL_URL: "https://api.matrix-os.com.other.test" },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: undefined },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_EXPIRES_AT: undefined },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_EXPIRES_AT: String(CANARY_TIME) },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_EXPIRES_AT: String(CANARY_TIME + 3_600_001) },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: "https://tc-abcd0123---matrix-platform-other.a.run.app" },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: CANDIDATE_ORIGIN + "/" },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: CANDIDATE_ORIGIN + ":443" },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: CANDIDATE_ORIGIN + "/broker" },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: CANDIDATE_ORIGIN.replace("https://", "https://user@") },
    { MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_ORIGIN: CANDIDATE_ORIGIN + ".lookalike.test" },
  ])("fails closed before using an invalid canary override (%j)", overrides => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const broker = managedTerminalBrokerFromEnv({ ...previewEnvironment(), ...candidateOverrides, ...overrides }, {
      now: () => CANARY_TIME, fetch,
    });
    expect(broker).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fences an expired tag before requests and between peer lookup and terminal dispatch", async () => {
    let time = CANARY_TIME;
    const expiresAt = Number(candidateOverrides.MATRIX_MANAGED_TERMINAL_CONTROL_CANARY_EXPIRES_AT);
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async () => candidateComputers())
      .mockImplementationOnce(async () => {
        time = expiresAt;
        return candidateComputers();
      });
    const broker = managedTerminalBrokerFromEnv({ ...previewEnvironment(), ...candidateOverrides }, { now: () => time, fetch });
    const [peer] = (await broker!.computers()).computers;
    const app = chatTerminalApp(broker!, peer!.workspaceId, new AbortController().signal);
    const input = await app.request("/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "read", lines: 10 }),
    });
    expect(input.status).not.toBe(200);
    await expect(broker!.computers()).rejects.toThrow(/expired/i);
    await expect(broker!.terminals("target")).rejects.toThrow(/expired/i);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([, init]) => JSON.parse(String(init?.body)).request.kind === "computers")).toBe(true);
  });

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
