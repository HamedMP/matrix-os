import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { UpgradeWebSocket, WSContext, WSEvents } from "hono/ws";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as tabSessions from "../../packages/gateway/src/terminal/tab-session.js";
import { registerTerminalWebSocketRoutes } from "../../packages/gateway/src/server/terminal-ws-routes.js";
import { createTerminalLiveOwnership } from "../../packages/gateway/src/terminal-live-ownership.js";

const TERMINAL_REF = {
  workspaceId: "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  tabId: "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
};
const OWNER_ID = "user_terminal_owner";
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

interface AttachInput {
  viewerId: string;
  mode: string;
  onFrame(frame: unknown): void;
  onClose(): void;
  onError(error: Error): void;
}

function gate() {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const passed = new Promise<void>((resolve, reject) => { open = resolve; fail = reject; });
  return { passed, open, fail };
}

/** The production route over real live ownership; only the runtime and socket are doubles. */
function tabRoute(input: { authorization?: Promise<void>; admission?: Promise<void> } = {}) {
  const app = new Hono();
  const ownership = createTerminalLiveOwnership();
  const streams: { input: AttachInput; send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  const attach = vi.fn((attachInput: AttachInput) => {
    const stream = { input: attachInput, send: vi.fn(), close: vi.fn() };
    streams.push(stream);
    return stream;
  });
  const listWorkspaces = vi.fn(async () => {
    await input.authorization;
    return [{ id: TERMINAL_REF.workspaceId, tabs: [{ id: TERMINAL_REF.tabId, accessScope: "owner" }] }];
  });
  const captureTerminalEvent = vi.fn();
  const logBestEffortFailure = vi.fn();
  const getPrincipal = vi.fn(() => ({ userId: OWNER_ID, source: "jwt" as const }));
  const homePath = mkdtempSync(join(tmpdir(), "terminal-tab-lifecycle-"));
  homes.push(homePath);
  let events: WSEvents | undefined;
  registerTerminalWebSocketRoutes({
    app,
    upgradeWebSocket: ((createEvents: (context: never) => WSEvents | Promise<WSEvents>) =>
      async (context: never) => {
        events = await createEvents(context);
        return new Response(null, { status: 200 });
      }) as UpgradeWebSocket,
    homePath,
    terminalWorkspaceRuntime: { attach, listWorkspaces } as never,
    terminalLiveOwnership: ownership,
    workspaceSessionRuntimeBridge: { consumeSessionAttachment: vi.fn() } as never,
    terminalRuntimeOwnerIds: [OWNER_ID],
    chatRepository: null,
    terminalWorkspaceProjectAdmission: {
      withWorkspace: async (_owner: string, _workspace: string, _kind: string, run: () => Promise<unknown>) => {
        await input.admission;
        return run();
      },
    } as never,
    captureTerminalEvent,
    getPrincipal,
    logBestEffortFailure,
    logUnexpectedJsonParseFailure: vi.fn(),
    logUnexpectedWsSendFailure: vi.fn(),
  });

  const open = async (query = "", client = "browser") => {
    await app.request(
      `/ws/terminal/tab?workspaceId=${TERMINAL_REF.workspaceId}&tabId=${TERMINAL_REF.tabId}&client=${client}${query}`,
    );
    const socketEvents = events!;
    const sent: Record<string, unknown>[] = [];
    const close = vi.fn();
    const context = { send: (frame: string) => { sent.push(JSON.parse(frame)); }, close } as unknown as WSContext;
    socketEvents.onOpen?.(new Event("open"), context);
    return {
      sent,
      close,
      message: (frame: object) => socketEvents.onMessage?.({ data: JSON.stringify(frame) } as never, context),
      disconnect: () => socketEvents.onClose?.(new Event("close") as never, context),
    };
  };
  return { open, ownership, streams, attach, listWorkspaces, captureTerminalEvent, logBestEffortFailure, getPrincipal };
}

const input = (data: string) => ({ type: "input", terminalRef: TERMINAL_REF, data });
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

describe("/ws/terminal/tab attach lifecycle", () => {
  it("never reaches the runtime or keeps a viewer when the socket closes during authorization", async () => {
    const authorization = gate();
    const route = tabRoute({ authorization: authorization.passed });
    const sessions = vi.spyOn(tabSessions, "createTerminalTabSession");
    onTestFinished(() => { sessions.mockRestore(); });
    const peer = await route.open("&lease=exclusive");
    expect(route.listWorkspaces).toHaveBeenCalledOnce();

    peer.disconnect();
    authorization.open();

    await sessions.mock.results[0]!.value.settled;
    expect(route.ownership.attachedViewerCount()).toBe(0);
    expect(route.attach).not.toHaveBeenCalled();
    expect(peer.sent).toEqual([]);
    expect(route.captureTerminalEvent).not.toHaveBeenCalled();
  });

  it("closes a runtime stream that attaches after the socket closed during project admission", async () => {
    const admission = gate();
    const route = tabRoute({ admission: admission.passed });
    const peer = await route.open();
    await vi.waitFor(() => expect(route.ownership.attachedViewerCount()).toBe(1));

    peer.disconnect();
    expect(route.ownership.attachedViewerCount()).toBe(0);
    admission.open();

    await vi.waitFor(() => expect(route.streams[0]?.close).toHaveBeenCalledOnce());
    route.streams[0]!.input.onFrame({ type: "pong", terminalRef: TERMINAL_REF });
    route.streams[0]!.input.onClose();
    expect(peer.sent).toEqual([]);
    expect(peer.close).not.toHaveBeenCalled();
    expect(route.captureTerminalEvent.mock.calls.map(([event]) => event)).toEqual(["attach-request"]);
  });

  it("logs but does not send an attach failure that arrives after the socket closed", async () => {
    const authorization = gate();
    const route = tabRoute({ authorization: authorization.passed });
    const peer = await route.open();
    peer.disconnect();
    authorization.fail(new Error("runtime gone"));

    await vi.waitFor(() => expect(route.logBestEffortFailure)
      .toHaveBeenCalledWith("Terminal tab authorization failed", expect.any(Error)));
    expect(peer.sent).toEqual([]);
    expect(peer.close).not.toHaveBeenCalled();
  });

  it("delivers input sent before the attach completes, in order, and keeps it out of telemetry", async () => {
    const admission = gate();
    const route = tabRoute({ admission: admission.passed });
    const peer = await route.open();
    peer.message(input("early"));
    peer.message({ type: "ping", terminalRef: TERMINAL_REF });
    await settle();
    expect(route.attach).not.toHaveBeenCalled();
    admission.open();

    await vi.waitFor(() => expect(route.streams[0]?.send).toHaveBeenCalledTimes(2));
    expect(route.streams[0]!.send.mock.calls.map(([frame]) => frame))
      .toEqual([input("early"), { type: "ping", terminalRef: TERMINAL_REF }]);

    peer.disconnect();
    expect(route.streams[0]!.close).toHaveBeenCalledOnce();
    expect(route.ownership.attachedViewerCount()).toBe(0);
    expect(route.captureTerminalEvent.mock.calls).toEqual([
      ["attach-request", { client: "browser", mode: "soft" }],
      ["close", { client: "browser" }],
    ]);
  });

  it("closes with 1013 when early input overflows the queue", async () => {
    const authorization = gate();
    const route = tabRoute({ authorization: authorization.passed });
    const peer = await route.open();
    for (let index = 0; index < 33; index += 1) peer.message({ type: "ping", terminalRef: TERMINAL_REF });

    expect(peer.close.mock.calls).toEqual([[1013, "Terminal input queue full"]]);
    expect(route.captureTerminalEvent.mock.calls).toEqual([["input-overflow", { client: "browser" }]]);
    authorization.open();
    await settle();
    expect(route.attach).not.toHaveBeenCalled();
    expect(route.ownership.attachedViewerCount()).toBe(0);
  });

  it("revokes the previous writer when another client takes the exclusive lease", async () => {
    const route = tabRoute();
    const first = await route.open("&lease=exclusive");
    await vi.waitFor(() => expect(route.streams).toHaveLength(1));
    await settle();
    const second = await route.open("&lease=exclusive", "cli");
    await vi.waitFor(() => expect(route.streams).toHaveLength(2));

    expect(first.sent).toEqual([{ type: "lease-revoked", terminalRef: TERMINAL_REF, epoch: 1 }]);
    expect(route.streams[0]!.send.mock.calls).toEqual([[
      { type: "resize", terminalRef: TERMINAL_REF, mode: "soft", size: { cols: 120, rows: 36 } },
    ]]);
    first.message(input("late"));
    await vi.waitFor(() => expect(first.sent.at(-1))
      .toEqual({ type: "error", code: "read_only", message: "Terminal is read-only" }));
    expect(route.streams[0]!.send).toHaveBeenCalledOnce();

    expect(route.streams[1]!.input.mode).toBe("hard");
    route.streams[1]!.input.onFrame({ type: "attached", terminalRef: TERMINAL_REF });
    expect(second.sent).toEqual([
      { type: "attached", terminalRef: TERMINAL_REF, ownership: "writer", leaseEpoch: 2 },
    ]);
  });

  it("reports a runtime stream failure and a failed mutation with their own codes", async () => {
    const route = tabRoute();
    const runtimeFailure = await route.open();
    await vi.waitFor(() => expect(route.streams).toHaveLength(1));
    route.streams[0]!.input.onError(new Error("/run/private.sock"));
    expect(runtimeFailure.sent).toEqual([{ type: "error", code: "runtime_unavailable", message: "Terminal unavailable" }]);
    expect(runtimeFailure.close).toHaveBeenCalledOnce();
    expect(route.captureTerminalEvent).toHaveBeenLastCalledWith("runtime-error", { client: "browser" });

    const mutationFailure = await route.open();
    await vi.waitFor(() => expect(route.streams).toHaveLength(2));
    route.streams[1]!.send.mockImplementation(() => { throw new Error("stream gone"); });
    mutationFailure.message(input("x"));
    await vi.waitFor(() => expect(mutationFailure.close).toHaveBeenCalledOnce());
    expect(mutationFailure.sent)
      .toEqual([{ type: "error", code: "authorization_failed", message: "Terminal operation unavailable" }]);
  });

  it("rejects the app client kind, which belongs to the App OS transport", async () => {
    const route = tabRoute();
    const peer = await route.open("", "app");
    expect(peer.sent).toEqual([{ type: "error", code: "invalid_request", message: "Invalid request" }]);
    expect(peer.close).toHaveBeenCalledOnce();
    expect(route.getPrincipal).not.toHaveBeenCalled();
  });
});
