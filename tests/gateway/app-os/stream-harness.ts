import { once } from "node:events";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { UpgradeWebSocket, WSContext, WSEvents } from "hono/ws";
import { vi } from "vitest";
import {
  AppOsServerFrameSchema, MAX_APP_OS_SNAPSHOT_CHUNK_BYTES, appOsFailure, createAppOsChunkAssembler, requiredAppOsScope,
  type AppOsFailure, type AppOsOperationName, type AppOsScope, type AppOsServerFrame,
} from "@matrix-os/contracts/app-os";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { registerAppOsSocket, type AppOsSocketOptions } from "../../../packages/gateway/src/app-os/socket.js";
import { createTerminalEventHub } from "../../../packages/gateway/src/terminal-agent/events.js";
import { createTerminalLiveOwnership } from "../../../packages/gateway/src/terminal-live-ownership.js";

export const OWNER = "user_owner";
export const REF = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
export const CHAT_REF = { workspaceId: REF.workspaceId, tabId: `tt_${"c".repeat(32)}` };
export const HERDR_REF = { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId: `tt_${"d".repeat(32)}` };
export const OWNERSHIP_KEY = `${OWNER}:${REF.workspaceId}:${REF.tabId}`;
/** Any app installation. The authorizer sends one with every approval request. */
export const INSTALLATION = "a".repeat(64);
export const needsApproval = () => appOsFailure("approval_required", "terminal.control", INSTALLATION);
export const ATTACH = { ref: REF, mode: "control", cols: 80, rows: 24 } as const;
const SIZE = { cols: 80, rows: 24 };

type Authorized = { ok: true; app: { identity: string }; scope: AppOsScope } | AppOsFailure;
type RuntimeFrame = Record<string, unknown> & { type: string };

const cleanup: Array<() => Promise<void> | void> = [];
export async function cleanupHarness() { for (const close of cleanup.splice(0).reverse()) await close(); }

function tab(ref: { workspaceId: string; tabId: string }, name: string, accessScope = "owner") {
  return { id: ref.tabId, workspaceId: ref.workspaceId, name, cwd: "projects/secret", status: "running", accessScope, updatedAt: "2026-12-02T10:00:00.000Z" };
}

/**
 * The real socket, streams, terminal session, live ownership and event hub over
 * a fake peer and a fake terminal runtime. `peer.hold()` stops write completions,
 * which is what a connection that does not drain looks like to the gateway.
 */
export async function appOsHarness(overrides: Record<string, unknown> = {}, admission: Record<string, unknown> = {},
  native?: (app: Hono) => Pick<AppOsSocketOptions, "publicTerminal">,
) {
  const homePath = await mkdtemp(join(tmpdir(), "app-os-stream-"));
  cleanup.push(() => rm(homePath, { recursive: true, force: true }));
  const workspaces = [
    { id: REF.workspaceId, scope: "main", status: "running", tabs: [tab(REF, "Main"), tab(CHAT_REF, "Chat", "chat")] },
    { id: HERDR_REF.workspaceId, scope: "main", status: "running", tabs: [tab(HERDR_REF, "Herdr")] },
  ];
  const attachments: Array<{
    input: { viewerId: string; mode: string; fromSeq: number; onClose(): void; onError(error: Error): void };
    emit(frame: RuntimeFrame): void; sent: RuntimeFrame[]; closed: boolean;
  }> = [];
  const listWorkspaces = vi.fn(async (): Promise<unknown> => workspaces);
  const runtime = {
    listWorkspaces,
    attach: vi.fn((input: never) => {
      const { onFrame } = input as { onFrame(frame: unknown): void };
      const attachment = {
        input, sent: [] as RuntimeFrame[], closed: false,
        emit: (frame: RuntimeFrame) => onFrame({ terminalRef: REF, revision: 1, ...frame }),
      };
      attachments.push(attachment);
      queueMicrotask(() => {
        attachment.emit({ type: "attached", canonicalSize: SIZE, nextSeq: 0, capabilities: ["binary-input-v1"] });
        attachment.emit({ type: "replay-end", nextSeq: 0 });
      });
      return { send: (frame: RuntimeFrame) => { attachment.sent.push(frame); }, close: () => { attachment.closed = true; } };
    }),
  };
  const ownership = createTerminalLiveOwnership();
  cleanup.push(() => ownership.close());
  const hub = createTerminalEventHub({
    runtime: runtime as never, status: { list: async () => new Map() } as never, autoStart: false,
    seen: { get: () => undefined, mark: () => {}, retain: () => {} } as never,
  });
  cleanup.push(() => hub.shutdown());
  const grantListeners = new Set<(identity: string) => void>();
  const authorize = vi.fn(async (app: string, operation: string, input: unknown, _installation: string): Promise<Authorized> =>
    ({ ok: true, app: { identity: app }, scope: requiredAppOsScope(operation as AppOsOperationName, input) }));

  const app = new Hono();
  const nativeOptions = native?.(app);
  const ws = native && createNodeWebSocket({ app });
  let upgraded: WSEvents | undefined;
  const upgradeWebSocket = ((createEvents: (context: never) => WSEvents | Promise<WSEvents>) => async (context: never) => {
    upgraded = await createEvents(context);
    return new Response(null, { status: 200 });
  }) as unknown as UpgradeWebSocket;
  const socket = registerAppOsSocket({
    app, upgradeWebSocket: ws?.upgradeWebSocket ?? upgradeWebSocket, authorize,
    onGrantsChanged: (listener: (identity: string) => void) => {
      grantListeners.add(listener);
      return () => { grantListeners.delete(listener); };
    },
    resolveOwner: () => ({ ok: true as const, principal: { userId: OWNER, source: "jwt" as const } }),
    resolveIdentity: async (name: string) => name,
    terminalEvents: hub,
    terminal: {
      homePath,
      terminalWorkspaceRuntime: runtime as never,
      terminalLiveOwnership: ownership,
      workspaceSessionRuntimeBridge: { consumeSessionAttachment: vi.fn() } as never,
      terminalRuntimeOwnerIds: [OWNER],
      chatRepository: null,
      terminalWorkspaceProjectAdmission: {
        withWorkspace: (_owner: string, _workspace: string, _action: string, run: () => Promise<unknown>) => run(),
        ...admission,
      } as never,
      telemetry: { attachRequest: vi.fn(), inputOverflow: vi.fn(), runtimeError: vi.fn(), close: vi.fn() },
      logBestEffortFailure: vi.fn(),
      logUnexpectedWsSendFailure: vi.fn(),
    },
    ...nativeOptions,
    ...overrides,
  });
  cleanup.push(() => socket.close());

  async function listen(): Promise<string> {
    if (!ws) throw new Error("native transport disabled");
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    ws.injectWebSocket(server);
    cleanup.splice(cleanup.length - 1, 0, () => new Promise<void>((resolve) => { server.close(() => resolve()); }));
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no listener");
    return `http://127.0.0.1:${address.port}`;
  }

  async function connect(query = "app=my-terminal", installation = `&installation=${INSTALLATION}`) {
    upgraded = undefined;
    const response = await app.request(`/ws/app-os?${query}${installation}`);
    const events = upgraded as WSEvents | undefined;
    const frames: AppOsServerFrame[] = [];
    const received: Record<string, Array<Record<string, unknown> & { type: string }>> = {};
    const assemblers = new Map<string, ReturnType<typeof createAppOsChunkAssembler>>();
    const waiting: Array<(error?: Error) => void> = [];
    let holding = false;
    const raw = {
      failSend: false,
      send: vi.fn((text: string, done: (error?: Error) => void) => {
        if (raw.failSend) throw new Error("EPIPE /home/matrix/secret");
        const frame = AppOsServerFrameSchema.parse(JSON.parse(text));
        frames.push(frame);
        // Every attach ends its replay once, and a writer then hears of its lease. Tests are about the rest.
        if (frame.type === "event" && frame.event.type !== "replay-end" && frame.event.ownership !== "writer") (received[frame.id] ??= []).push(frame.event as never);
        if (frame.type === "chunk") {
          if (Buffer.byteLength(frame.data) > MAX_APP_OS_SNAPSHOT_CHUNK_BYTES) throw new Error("oversized chunk");
          const assembler = assemblers.get(frame.id) ?? createAppOsChunkAssembler(frame.id);
          assemblers.set(frame.id, assembler);
          const result = assembler.push(frame);
          if (result.done) (received[frame.id] ??= []).push(result.event as never);
        }
        if (holding) waiting.push(done); else done();
      }),
      close: vi.fn((_code?: number, _reason?: string) => { events?.onClose?.({} as never, context); }),
      terminate: vi.fn(() => { events?.onClose?.({} as never, context); }),
    };
    const context = { raw, close: raw.close, send: (text: string) => raw.send(text, () => {}) } as unknown as WSContext;
    if (response.status === 200) events?.onOpen?.(new Event("open"), context);
    const send = (frame: unknown) => {
      events?.onMessage?.({ data: typeof frame === "string" ? frame : JSON.stringify(frame) } as never, context);
    };
    const peer = {
      response, frames, received, raw, send,
      open: (id: string, input: unknown = ATTACH, operation = "terminal.tab.attach") => send({ type: "open", id, operation, input }),
      type: (id: string, data: string) => send({ type: "data", id, frame: { type: "input", data } }),
      drop: () => events?.onClose?.({} as never, context),
      hold: () => { holding = true; },
      release: () => {
        holding = false;
        while (waiting.length > 0) waiting.shift()!();
      },
      of: (id: string) => frames.filter((frame) => "id" in frame && frame.id === id),
      has: (type: string, id?: string) => frames.some((frame) => frame.type === type && (id === undefined || ("id" in frame && frame.id === id))),
      closedWith: (id: string) => frames.flatMap((frame) => frame.type === "closed" && frame.id === id ? [frame.reason] : []),
      refusedWith: (id: string) => frames.flatMap((frame) => frame.type === "error" && frame.id === id ? [frame.error.code] : []),
      async opened(id: string, input: unknown = ATTACH, operation = "terminal.tab.attach") {
        peer.open(id, input, operation);
        await vi.waitFor(() => { if (!peer.has("opened", id)) throw new Error(`not opened: ${JSON.stringify(frames)}`); });
      },
    };
    return peer;
  }

  return {
    app, socket, authorize, attachments, runtime, listWorkspaces, ownership, hub, connect, listen, grantListeners,
    grantsChanged: (identity = "my-terminal") => { for (const listener of grantListeners) listener(identity); },
  };
}

export const output = (seq: number, data: string) => ({ type: "output", seq, data });
export const snapshot = (ansi: string) => ({ type: "snapshot", canonicalSize: SIZE, seq: 1, ansi, viewport: { top: 0, rows: 24 } });
/** Let every already-queued promise and I/O callback run. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
