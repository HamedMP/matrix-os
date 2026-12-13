import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { WebSocket } from "ws";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import type { UpgradeWebSocket, WSContext, WSEvents } from "hono/ws";
import type { HostedHerdrRow } from "@matrix-os/terminal-runtime";
import { createTerminalEventHub, type TerminalEventHub, type TerminalEventSubscriber } from "../../packages/gateway/src/terminal-agent/events.js";
import type { TerminalSeenStore } from "../../packages/gateway/src/terminal-agent/seen-store.js";
import { registerTerminalEventWebSocket } from "../../packages/gateway/src/terminal-agent/events-ws.js";

const OWNER = "user_owner";
const matrixWorkspace = "tws_0123456789abcdef0123456789abcdef";
const matrixTab = "tt_0123456789abcdef0123456789abcdef";
const herdrTab = "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function workspace(id: string, tabId: string, status = "running") {
  return {
    id, scope: "main", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 0,
    createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
    tabs: [{
      id: tabId, workspaceId: id, name: "shell", cwd: "", status, revision: 0, order: 0, accessScope: "owner",
      createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
    }],
  };
}

function memorySeen(): TerminalSeenStore & { marked: string[] } {
  const entries = new Map<string, { at: number; finished: boolean }>();
  const marked: string[] = [];
  return {
    marked,
    get: (key) => entries.get(key),
    mark: (key, at, finished) => { marked.push(key); entries.set(key, { at, finished }); },
    retain: () => undefined,
    size: () => entries.size,
    load: async () => undefined,
  };
}

async function gateway(options: { tabStatus?: string; seen?: TerminalSeenStore } = {}) {
  const hub = createTerminalEventHub({
    runtime: {
      listWorkspaces: async () => [
        workspace(matrixWorkspace, matrixTab, options.tabStatus), workspace(HERDR_TERMINAL_WORKSPACE_ID, herdrTab, options.tabStatus),
      ] as never,
    },
    status: { get: async () => undefined, list: async () => new Map() },
    ...(options.seen ? { seen: options.seen } : {}),
    autoStart: false,
  });
  cleanup.push(() => hub.shutdown());
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  const query = (c: Context, name: string) => new URL(c.req.url).searchParams.get(name) ?? undefined;
  registerTerminalEventWebSocket({
    app, upgradeWebSocket: ws.upgradeWebSocket, hub,
    getPrincipal: (c) => ({ userId: query(c, "user") ?? "", source: "test" as never }),
    getPreviewTerminalOwner: (c) => query(c, "previewOwner"),
    terminalOwnerIds: [OWNER],
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  async function connect(search: string, until: string) {
    const socket = new WebSocket(`ws://127.0.0.1:${address!.port}/ws/terminal/events?${search}`);
    cleanup.push(() => socket.terminate());
    const frames: Array<Record<string, unknown>> = [];
    socket.on("message", (data) => { frames.push(JSON.parse(String(data))); });
    const start = Date.now();
    while (!frames.some((frame) => frame.type === until)) {
      if (Date.now() - start > 2_000) throw new Error(`timed out; frames: ${JSON.stringify(frames)}`);
      await hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return { socket, frames, frame: frames.find((frame) => frame.type === until)! };
  }
  return {
    connect,
    async snapshot(search: string) {
      return (await connect(search, "snapshot")).frame as { tabs: Array<{ ref: { workspaceId: string } }> };
    },
  };
}

// Fault detected: a delegated preview collaborator discovers the owner's personal Herdr shells.
describe("WS /ws/terminal/events", () => {
  it("streams Herdr terminals to the owner but not to a delegated preview collaborator", async () => {
    const { snapshot } = await gateway();
    const owner = await snapshot(`user=${OWNER}`);
    expect(owner.tabs.map((tab) => tab.ref.workspaceId)).toEqual([matrixWorkspace, HERDR_TERMINAL_WORKSPACE_ID]);
    const collaborator = await snapshot(`user=user_collaborator&previewOwner=${OWNER}`);
    expect(collaborator.tabs.map((tab) => tab.ref.workspaceId)).toEqual([matrixWorkspace]);
  });

  // Fault detected: attention (done/seen) names the owner's Herdr tabs to a
  // collaborator, or lets the collaborator mark them seen for the owner.
  it("keeps Herdr tabs out of a delegated collaborator's attention and seen marks", async () => {
    const seen = memorySeen();
    const { connect } = await gateway({ tabStatus: "exited", seen });
    const owner = await connect(`user=${OWNER}`, "attention");
    expect(Object.keys(owner.frame.tabs as object).some((key) => key.startsWith(HERDR_TERMINAL_WORKSPACE_ID))).toBe(true);
    const collaborator = await connect(`user=user_collaborator&previewOwner=${OWNER}`, "attention");
    const keys = Object.keys(collaborator.frame.tabs as object);
    expect(keys.length).toBe(1);
    expect(keys.some((key) => key.startsWith(HERDR_TERMINAL_WORKSPACE_ID))).toBe(false);

    collaborator.socket.send(JSON.stringify({ type: "seen", ref: { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId: herdrTab } }));
    collaborator.socket.send(JSON.stringify({ type: "seen", ref: { workspaceId: matrixWorkspace, tabId: matrixTab } }));
    const start = Date.now();
    while (seen.marked.length === 0) {
      if (Date.now() - start > 2_000) throw new Error("no seen mark arrived");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.marked.every((key) => !key.startsWith(HERDR_TERMINAL_WORKSPACE_ID))).toBe(true);
  });
});

// Spec 2706 layer 4: the events socket accepts a bounded "seen" frame from the
// owner and still closes on anything else.

const seenRef = { workspaceId: "tws_0123456789abcdef0123456789abcdef", tabId: "tt_0123456789abcdef0123456789abcdef" };

type Handlers = {
  onOpen(event: unknown, ws: FakeSocket): void;
  onMessage(event: { data: unknown }, ws: FakeSocket): void;
  onClose(): void;
};
interface FakeSocket { sent: string[]; closed: Array<[number, string]>; send(data: string): void; close(code: number, reason: string): void; raw?: unknown }

function harness() {
  let factory: ((c: unknown) => Handlers) | null = null;
  const marks: unknown[] = [];
  const hub: TerminalEventHub = {
    subscribe: (_subscriber: TerminalEventSubscriber) => ({
      touch: () => undefined,
      close: () => undefined,
      markSeen: (marked) => { marks.push(marked); return true; },
    }),
    tick: async () => undefined,
    size: () => 1,
    shutdown: () => undefined,
  };
  registerTerminalEventWebSocket({
    app: { get: () => undefined } as unknown as Hono,
    upgradeWebSocket: ((created: (c: unknown) => Handlers) => { factory = created; return () => undefined; }) as unknown as UpgradeWebSocket,
    hub,
    getPrincipal: () => ({ userId: "owner" }) as never,
    terminalOwnerIds: ["owner"],
  });
  const ws: FakeSocket = {
    sent: [], closed: [],
    send(data) { this.sent.push(data); },
    close(code, reason) { this.closed.push([code, reason]); },
  };
  const handlers = factory!({ get: () => undefined });
  handlers.onOpen({}, ws);
  return { ws, handlers, marks };
}

describe("terminal events socket", () => {
  it("passes a seen mark to the hub without a reply", () => {
    const h = harness();
    h.handlers.onMessage({ data: JSON.stringify({ type: "seen", ref: seenRef }) }, h.ws);
    expect(h.marks).toEqual([seenRef]);
    expect(h.ws.sent).toEqual([]);
    expect(h.ws.closed).toEqual([]);
  });

  it("still answers pings", () => {
    const h = harness();
    h.handlers.onMessage({ data: JSON.stringify({ type: "ping" }) }, h.ws);
    expect(h.ws.sent).toEqual([JSON.stringify({ type: "pong" })]);
  });

  it.each([
    ["a malformed ref", { type: "seen", ref: { workspaceId: "../x", tabId: seenRef.tabId } }],
    ["extra fields", { type: "seen", ref: seenRef, at: "2026-11-11T10:00:00.000Z" }],
    ["an unknown type", { type: "mark-all-seen" }],
  ])("closes the socket on %s", (_label, frame) => {
    const h = harness();
    h.handlers.onMessage({ data: JSON.stringify(frame) }, h.ws);
    expect(h.marks).toEqual([]);
    expect(h.ws.closed[0]?.[0]).toBe(1003);
  });
});

describe("opted-in adopted terminal event recovery", () => {
  it.each([
    { delivery: "normal delivery", failedAgain: false },
    { delivery: "seen attention delivery", failedAgain: false },
    { delivery: "normal delivery followed by a failed ordinary poll", failedAgain: true },
  ])(
    "invalidates once and discards a pre-gap read when backlog is found by $delivery",
    async ({ delivery, failedAgain }) => {
      const row: HostedHerdrRow = {
        ref: { workspaceId: "tws_48455244524144500123456789abcdef", tabId: "tt_cccccccccccccccccccccccccccccccc" },
        incarnation: "ti_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", admittedAt: "2026-11-11T10:00:00.000Z",
        session: "work", address: "t1j0", space: { id: "sp_work", name: null }, tab: { id: "tb_work", name: null },
        foreground: { name: "codex", agent: "codex" }, agentSessionTitle: "Old Review changes",
      };
      const preGap = Promise.withResolvers<HostedHerdrRow[]>();
      const postGap = Promise.withResolvers<HostedHerdrRow[]>();
      const afterFailure = Promise.withResolvers<HostedHerdrRow[]>();
      const listAdopted = vi.fn(async () => [] as HostedHerdrRow[])
        .mockResolvedValueOnce([row]).mockReturnValueOnce(preGap.promise).mockReturnValueOnce(postGap.promise)
        .mockReturnValueOnce(afterFailure.promise);
      const ordinary = workspace(matrixWorkspace, matrixTab, "exited");
      let ordinaryUnavailable = false;
      const hub = createTerminalEventHub({
        runtime: { listWorkspaces: async () => {
          if (ordinaryUnavailable) throw new Error("fixture ordinary poll failed");
          return [ordinary] as never;
        } },
        status: { get: async () => undefined, list: async () => new Map() },
        listAdopted, seen: memorySeen(), autoStart: false,
      });
      const app = new Hono();
      let events: WSEvents | undefined;
      registerTerminalEventWebSocket({
        app, hub, terminalOwnerIds: [OWNER], getPrincipal: () => ({ source: "jwt", userId: OWNER }),
        upgradeWebSocket: ((factory: (c: Context) => WSEvents) => (c: Context) => {
          events = factory(c);
          return c.text("upgrade");
        }) as UpgradeWebSocket,
      });

      const frames: Array<{ type: string; tabs?: unknown[] }> = [];
      const raw = { bufferedAmount: 0 };
      const peer = { raw, send: (data: string) => frames.push(JSON.parse(data)), close: vi.fn() } as unknown as WSContext;
      try {
        await app.request("/ws/terminal/events?scopes=herdr&sidebar=herdr");
        events!.onOpen?.(new Event("open"), peer);
        await expect.poll(() => JSON.stringify(frames)).toContain(row.incarnation);
        await hub.tick();
        expect(listAdopted).toHaveBeenCalledTimes(2);
        raw.bufferedAmount = 2 * 1024 * 1024;
        if (delivery === "seen attention delivery") {
          events!.onMessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "seen", ref: seenRef }) }), peer);
        } else {
          ordinary.tabs[0]!.name = "Finished shell";
          await hub.tick();
        }
        expect(frames.filter((frame) => frame.type === "missed")).toHaveLength(1);
        const firstGap = frames.length;
        raw.bufferedAmount = 0;
        // The adopted pane has since been removed. The read already in flight
        // still returns its old birth, and a fresh read is explicitly pending.
        preGap.resolve([row]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        await hub.tick();
        expect(listAdopted).toHaveBeenCalledTimes(3);
        expect(frames.slice(firstGap).filter((frame) => frame.type === "snapshot")).toEqual([]);
        expect(JSON.stringify(frames.slice(firstGap))).not.toContain(row.incarnation);

        if (failedAgain) {
          ordinaryUnavailable = true;
          await hub.tick();
          expect(frames.filter((frame) => frame.type === "missed")).toHaveLength(1);
          ordinaryUnavailable = false;
          // Even this recovery read captured the old pane before the newer gap.
          postGap.resolve([row]);
          await new Promise<void>((resolve) => setImmediate(resolve));
          await hub.tick();
          expect(listAdopted).toHaveBeenCalledTimes(4);
          expect(frames.slice(firstGap).filter((frame) => frame.type === "snapshot")).toEqual([]);
          afterFailure.resolve([]);
        } else {
          postGap.resolve([]);
        }
        await expect.poll(() => frames.slice(firstGap).filter((frame) => frame.type === "snapshot")).toHaveLength(1);
        expect(frames.filter((frame) => frame.type === "missed")).toHaveLength(1);
        expect(JSON.stringify(frames.slice(firstGap))).not.toContain(row.incarnation);
      } finally {
        preGap.resolve([]);
        postGap.resolve([]);
        afterFailure.resolve([]);
        events?.onClose?.(new CloseEvent("close"), peer);
        hub.shutdown();
      }
    },
  );
});
