import { z } from "zod/v4";
import type { HcSocket } from "@matrix-os/herdr-core-client/client";
import { HC_FRAME, HcFrameDecoder, encodeFrame, type HcFrame } from "@matrix-os/herdr-core-client/protocol";
import { CoreHello, HERDR_DIRECT_MAX_FRAME } from "./direct-allowlist.js";

const HELLO_MAX = 16 * 1024;
const MAX_PENDING = 48;
const MAX_BUFFERED = 2 * HERDR_DIRECT_MAX_FRAME;
const RPC_TIMEOUT_MS = 5_000;
const CoreReply = z.object({
  jsonrpc: z.literal("2.0"), id: z.number().int(), result: z.unknown().optional(), error: z.unknown().optional(),
});

export type DirectCoreSocket = HcSocket & { readonly writableLength?: number };
type Reply = { ok: true; result: unknown } | { ok: false };
type Receive = (reply: Reply) => void;

export function openDirectCore(options: {
  socket: DirectCoreSocket;
  hello(version: string): void;
  stream(frame: HcFrame): void;
  failed(): void;
}) {
  const { socket } = options;
  const decoder = new HcFrameDecoder(HERDR_DIRECT_MAX_FRAME - 9);
  // Bounded by MAX_PENDING and cleared on reply or connection teardown.
  const pending = new Map<number, { receive: Receive; timer: ReturnType<typeof setTimeout> }>();
  let nextId = 2;
  let closed = false;
  let framed = false;
  let handshake = Buffer.alloc(0);

  const helloTimer = setTimeout(fail, RPC_TIMEOUT_MS);
  helloTimer.unref();

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(helloTimer);
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
    socket.destroy();
  }

  function fail() {
    if (closed) return;
    close();
    options.failed();
  }

  function write(wire: Buffer | string) {
    if (closed) return;
    if ((socket.writableLength ?? 0) > MAX_BUFFERED) { fail(); return; }
    socket.write(wire);
  }

  socket.on("error", fail);
  socket.on("close", fail);
  socket.on("data", (chunk) => {
    if (closed) return;
    try {
      if (!framed) {
        const newline = chunk.indexOf(10);
        const first = newline < 0 ? chunk : chunk.subarray(0, newline);
        if (handshake.length + first.length > HELLO_MAX) { fail(); return; }
        handshake = Buffer.concat([handshake, first]);
        if (newline < 0) return;
        const { result } = CoreHello.parse(JSON.parse(handshake.toString("utf8")));
        handshake = Buffer.alloc(0);
        chunk = chunk.subarray(newline + 1);
        framed = true;
        clearTimeout(helloTimer);
        options.hello(result.version);
      }
      for (const frame of decoder.push(chunk)) {
        if (closed) break;
        if (frame.channel !== 0) {
          options.stream(frame);
          continue;
        }
        // Only correlated replies can reach the WebSocket on channel zero.
        if (frame.kind !== HC_FRAME.DATA) continue;
        const message = CoreReply.safeParse(JSON.parse(frame.payload.toString("utf8")));
        if (!message.success) continue;
        const reply = message.data;
        const call = pending.get(reply.id);
        if (!call) continue;
        pending.delete(reply.id);
        clearTimeout(call.timer);
        call.receive(reply.error === undefined && reply.result !== undefined ? { ok: true, result: reply.result } : { ok: false });
      }
    } catch (error: unknown) {
      console.warn("[herdr-direct] core protocol failed", error instanceof Error ? error.constructor.name : "UnknownError");
      fail();
    }
  });

  write('{"jsonrpc":"2.0","id":1,"method":"hello","params":{"framed":true}}\n');
  return {
    close,
    write,
    call(method: string, params: Record<string, unknown>, receive: Receive, timeoutMs = RPC_TIMEOUT_MS) {
      if (closed || !framed || pending.size >= MAX_PENDING) { receive({ ok: false }); return; }
      const id = nextId++;
      // A late attach or subscription reply opens a channel on the core.
      // End the connection on timeout so no untracked stream can survive.
      const timer = setTimeout(fail, timeoutMs);
      timer.unref();
      pending.set(id, { receive, timer });
      write(encodeFrame(0, HC_FRAME.DATA, Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }))));
    },
  };
}
