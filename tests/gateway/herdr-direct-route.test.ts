import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import { WebSocket, type RawData } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueHerdrTicket } from "../../packages/contracts/src/herdr-direct.js";
import {
  HC_FRAME, HcFrameDecoder, encodeCredit, encodeFrame,
} from "../../packages/herdr-core-client/src/protocol.js";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { mountHerdrDirectRoute } from "../../packages/gateway/src/herdr/direct-route.js";

const ownerId = "user_owner";
const computerId = "c210710d-4c44-4bf8-ac38-e5dc264e7939";
const audience = { ownerId, computerId };
const key = "a".repeat(32);
const now = 1_800_000_000_000;
const hello = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { framed: true } }) + "\n";
const mine = { address: "t1b2", labels: { "matrix.owner": "matrix", "matrix.workspace": "w", "matrix.tab": "tab" } };
const personal = { address: "t2", labels: {} };
const partial = { address: "t3", labels: { "matrix.owner": "matrix" } };
const response = (id: number, result: unknown) => ({ jsonrpc: "2.0", id, result });
function frame(message: unknown) { return encodeFrame(0, HC_FRAME.DATA, Buffer.from(JSON.stringify(message))); }
function bytes(raw: RawData): Buffer {
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
}

class TestCore extends EventEmitter {
  rpc: Array<{ id: number; method: string; params: Record<string, unknown> }> = [];
  stream: Buffer[] = [];
  private framed = false;
  private decoder = new HcFrameDecoder();
  destroy = vi.fn();

  write(raw: Buffer | string) {
    if (!this.framed) {
      expect(JSON.parse(raw.toString())).toMatchObject({ method: "hello", params: { framed: true } });
      this.framed = true;
      queueMicrotask(() => this.emit("data", Buffer.from(JSON.stringify(response(1, {
        version: "0.1.23", generation: 1, features: [], framed: true,
      })) + "\n")));
      return true;
    }
    const buffer = Buffer.from(raw);
    for (const part of this.decoder.push(buffer)) {
      if (part.channel !== 0) { this.stream.push(buffer); continue; }
      const call = JSON.parse(part.payload.toString()) as (typeof this.rpc)[number];
      this.rpc.push(call);
      const terminals = { terminals: [mine, personal, partial] };
      let reply = frame(response(call.id, {}));
      if (call.method === "terminal.list") reply = frame(response(call.id, terminals));
      if (call.method === "events.subscribe") reply = frame(response(call.id, { ...terminals, channel: 10, seq: 1 }));
      if (call.method === "terminal.get") {
        const terminal = terminals.terminals.find(({ address }) => address === call.params.terminal);
        reply = terminal ? frame(response(call.id, terminal)) : frame({ jsonrpc: "2.0", id: call.id, error: { code: 404, message: "/sensitive/core.sock" } });
      }
      if (call.method === "terminal.attach") reply = Buffer.concat([
        frame(response(call.id, { channel: 9, terminal: mine })), encodeFrame(9, HC_FRAME.DATA, Buffer.from("scrollback")), encodeCredit(9, 123),
      ]);
      queueMicrotask(() => this.emit("data", reply));
    }
    return true;
  }
}

const stop: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of stop.splice(0).reverse()) await close(); });

async function fixture(options: { enabled?: () => Promise<boolean>; bootAt?: number } = {}) {
  const app = new Hono();
  app.use("*", authMiddleware("runtime-token"));
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const core = new TestCore();
  const openCore = vi.fn(() => core);
  const drain = mountHerdrDirectRoute({
    app, upgradeWebSocket, openCore, bootAt: options.bootAt ?? now, now: () => now, ...audience, key,
    enabled: options.enabled ?? (async () => true),
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/herdr/direct`;
  stop.push(async () => { drain(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const ticket = async (issued = now, target = audience) => (await issueHerdrTicket(target, key, issued)).ticket;
  const connect = async (query: string, headers?: Record<string, string>) => {
    const ws = new WebSocket(`${url}?${query}`, { headers });
    stop.push(async () => { if (ws.readyState !== WebSocket.CLOSED) { const closed = once(ws, "close"); ws.terminate(); await closed; } });
    return new Promise<{ ws: WebSocket; status: number }>((resolve, reject) => {
      ws.once("open", () => { ws.off("error", reject); resolve({ ws, status: 101 }); });
      ws.once("unexpected-response", (_request, res) => {
        res.resume();
        ws.on("error", () => undefined);
        ws.terminate();
        resolve({ ws, status: res.statusCode ?? 0 });
      });
      ws.once("error", reject);
    });
  };
  const authorized = async () => {
    const { ws, status } = await connect(`ticket=${await ticket()}`);
    expect(status).toBe(101);
    const reply = once(ws, "message");
    ws.send(hello);
    expect(JSON.parse(bytes((await reply)[0]).toString())).toMatchObject({ id: 1, result: { framed: true } });
    return ws;
  };
  return { connect, ticket, authorized, core, openCore, drain };
}

function rpc(ws: WebSocket, method: string, params: Record<string, unknown> = {}, id = 2) {
  ws.send(frame({ jsonrpc: "2.0", id, method, params }));
}
async function rpcReply(ws: WebSocket) {
  const [raw] = await once(ws, "message");
  return JSON.parse(new HcFrameDecoder().push(bytes(raw))[0]!.payload.toString());
}

describe("owner-only Herdr direct socket", () => {
  it.each([-65_001, -1])("rejects expired or pre-boot tickets (%d ms)", async (offset) => {
    const f = await fixture({ bootAt: offset < -60_000 ? now - 80_000 : now });
    expect((await f.connect(`ticket=${await f.ticket(now + offset)}`)).status).toBe(403);
    expect(f.openCore).not.toHaveBeenCalled();
  });

  it("uses one ticket once even across simultaneous upgrades", async () => {
    const f = await fixture();
    const query = `ticket=${await f.ticket()}`;
    const replies = await Promise.all([f.connect(query), f.connect(query)]);
    expect(replies.map(({ status }) => status).sort()).toEqual([101, 403]);
    expect((await f.connect(query)).status).toBe(403);
  });

  it("refuses collaborators, wrong computers, session tokens and duplicate tickets", async () => {
    const f = await fixture();
    expect((await f.connect(`ticket=${await f.ticket(now, { ...audience, ownerId: "user_collaborator" })}`)).status).toBe(403);
    expect((await f.connect(`ticket=${await f.ticket(now, { ...audience, computerId: "foreign" })}`)).status).toBe(403);
    expect((await f.connect("token=runtime-token", { Authorization: "Bearer runtime-token" })).status).toBe(403);
    const ticket = await f.ticket();
    expect((await f.connect(`ticket=${ticket}&ticket=${ticket}`)).status).toBe(403);
    expect(f.openCore).not.toHaveBeenCalled();
  });

  it("keeps ticket query values out of application logs", async () => {
    const f = await fixture();
    const loggers = [
      vi.spyOn(console, "info").mockImplementation(() => undefined),
      vi.spyOn(console, "warn").mockImplementation(() => undefined),
      vi.spyOn(console, "error").mockImplementation(() => undefined),
    ];
    try {
      const ticket = await f.ticket();
      expect((await f.connect(`ticket=${ticket}&ticket=${ticket}`)).status).toBe(403);
      expect((await f.connect(`ticket=${ticket}`)).status).toBe(101);
      expect((await f.connect(`ticket=${ticket}`)).status).toBe(403);
      expect(JSON.stringify(loggers.flatMap((logger) => logger.mock.calls))).not.toContain(ticket);
    } finally {
      for (const logger of loggers) logger.mockRestore();
    }
  });

  it("checks the async gate before admitting a socket", async () => {
    const enabled = vi.fn(async () => false);
    const f = await fixture({ enabled });
    expect((await f.connect(`ticket=${await f.ticket()}`)).status).toBe(403);
    expect(enabled).toHaveBeenCalledOnce();
    expect(f.openCore).not.toHaveBeenCalled();
  });

  it("returns generic 403 for disallowed methods without a core call", async () => {
    const f = await fixture();
    const ws = await f.authorized();
    const methods = ["terminal.run", "terminal.label", "terminal.kill", "terminal.rm", "file.write", "machine.list", "server.stop", "doc.get"];
    for (const method of methods) {
      rpc(ws, method, { terminal: mine.address });
      expect(await rpcReply(ws)).toEqual({ jsonrpc: "2.0", id: 2, error: { code: 403, message: "forbidden" } });
    }
    expect(f.core.rpc).toEqual([]);
  });

  it("filters list, get, subscription snapshots and live events to Matrix terminals", async () => {
    const f = await fixture();
    const ws = await f.authorized();
    rpc(ws, "terminal.list");
    expect(await rpcReply(ws)).toMatchObject({ result: { terminals: [mine] } });
    rpc(ws, "terminal.get", { terminal: mine.address });
    expect(await rpcReply(ws)).toMatchObject({ result: mine });
    for (const method of ["terminal.get", "terminal.read", "terminal.attach", "events.subscribe"]) {
      rpc(ws, method, { terminal: personal.address, ...(method === "terminal.attach" ? { cols: 80, rows: 24 } : {}) });
      expect(await rpcReply(ws)).toMatchObject({ error: { code: 403, message: "forbidden" } });
    }
    rpc(ws, "events.subscribe");
    expect(await rpcReply(ws)).toMatchObject({ result: { terminals: [mine] } });
    expect(f.core.rpc.filter(({ method }) => method === "events.subscribe").map(({ params }) => params))
      .toEqual([{ labels: { "matrix.owner": "matrix" } }]);
    expect(f.core.rpc.some(({ method, params }) => method !== "terminal.get" && params.terminal === personal.address)).toBe(false);
    const live = (terminal: string) => encodeFrame(10, HC_FRAME.DATA, Buffer.from(JSON.stringify({
      jsonrpc: "2.0", method: "event", params: { type: "finished", terminal, seq: 2, data: { exit_code: 0 } },
    }) + "\n"));
    const output = once(ws, "message");
    f.core.emit("data", Buffer.concat([live(personal.address), live(partial.address), live(mine.address)]));
    expect(bytes((await output)[0])).toEqual(live(mine.address));
    await vi.waitFor(() => expect(f.core.stream).toEqual([
      encodeCredit(10, live(personal.address).length - 9), encodeCredit(10, live(partial.address).length - 9),
    ]));
  });

  it("passes attach DATA and CREDIT through on the authorized channel", async () => {
    const f = await fixture();
    const ws = await f.authorized();
    const frames: Buffer[] = [];
    ws.on("message", (raw) => frames.push(bytes(raw)));
    rpc(ws, "terminal.attach", { terminal: mine.address, cols: 80, rows: 24 });
    await vi.waitFor(() => expect(frames).toHaveLength(3));
    expect(frames[0]).toEqual(frame(response(2, { channel: 9, terminal: mine })));
    expect(frames[1]).toEqual(encodeFrame(9, HC_FRAME.DATA, Buffer.from("scrollback")));
    expect(frames[2]).toEqual(encodeCredit(9, 123));
    const input = encodeFrame(9, HC_FRAME.DATA, Buffer.from([0xff, 0x00]));
    const credit = encodeCredit(9, 10);
    ws.send(input);
    ws.send(credit);
    await vi.waitFor(() => expect(f.core.stream).toEqual([input, credit]));
    const closed = once(ws, "close");
    ws.send(encodeCredit(8, 10));
    expect((await closed)[0]).toBe(1008);
    expect(f.core.stream).toEqual([input, credit]);
  });

  it.each([
    [Buffer.alloc(1024 * 1024 + 1), 1009],
    [frame({ jsonrpc: "2.0", id: "2", method: "terminal.list" }), 1008],
    [frame({ jsonrpc: "2.0", id: 2, method: "terminal.send", params: { terminal: "remote/t1", text: "hi" } }), 1008],
    [frame({ jsonrpc: "2.0", id: 2, method: "terminal.wait", params: { terminal: "t1", children: "any" } }), 1008],
  ])("closes on excessive or schema-invalid frames", async (message, code) => {
    const f = await fixture();
    const ws = await f.authorized();
    const closed = once(ws, "close");
    ws.send(message);
    expect((await closed)[0]).toBe(code);
    expect(f.core.rpc).toEqual([]);
  });

  it("caps four direct sockets per owner, frees closed slots, and drains on shutdown", async () => {
    const f = await fixture();
    const socket = async () => f.connect(`ticket=${await f.ticket()}`);
    const active = await f.authorized();
    const first = await Promise.all(Array.from({ length: 3 }, socket));
    expect(first.map(({ status }) => status)).toEqual([101, 101, 101]);
    expect((await socket()).status).toBe(429);
    const closing = once(first[0]!.ws, "close");
    first[0]!.ws.close();
    await closing;
    const replacement = await socket();
    expect(replacement.status).toBe(101);
    const closes = [active, ...first.slice(1).map(({ ws }) => ws), replacement.ws].map((ws) => once(ws, "close"));
    f.drain();
    expect((await Promise.all(closes)).map(([code]) => code)).toEqual([1001, 1001, 1001, 1001]);
    expect(f.core.destroy).toHaveBeenCalledOnce();
    expect((await socket()).status).toBe(503);
  });
});
