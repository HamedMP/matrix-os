// Model-based check of the implementation against specs/2772-herdr-core-terminals/models/TerminalAttach.tla:
// for any sequence of DATA chunks, the real client + herdr adapter return exactly one
// CREDIT per chunk, only after the runtime has taken the chunk, with the chunk's size,
// and deliver chunks in order without loss or duplication — also when rendering throws.
import { EventEmitter } from "node:events";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { HcSocket } from "@matrix-os/herdr-core-client/client";
import { encodeFrame, HC_FRAME, HcFrameDecoder } from "@matrix-os/herdr-core-client/protocol";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";

const CHANNEL = 7;
const SESSION = `matrix-h-${"e".repeat(32)}`;
const TAB = `matrix-tab-${"e".repeat(32)}`;

/** A scripted core: answers hello and attach, then lets the test push DATA frames. */
function scriptedCore(log: string[]) {
  const socket = new EventEmitter() as EventEmitter & HcSocket & { push(payload: Buffer): void };
  const decoder = new HcFrameDecoder();
  let framed = false;
  socket.write = (data: Buffer | string) => {
    if (!framed) {
      framed = true;
      setImmediate(() => socket.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { version: "0.1.23", generation: 1, framed: true, features: [] } })}\n`)));
      return true;
    }
    for (const frame of decoder.push(Buffer.isBuffer(data) ? data : Buffer.from(data))) {
      if (frame.channel === 0) {
        const call = JSON.parse(frame.payload.toString("utf8")) as { id: number; method: string };
        // The adapter checks the terminal's labels (terminal.get) before it attaches.
        const result = call.method === "terminal.attach" ? { channel: CHANNEL }
          : call.method === "terminal.get" ? { address: "t1", labels: { "matrix.owner": "matrix", "matrix.workspace": SESSION, "matrix.tab": TAB } } : null;
        if (result) setImmediate(() => socket.emit("data", encodeFrame(0, HC_FRAME.DATA, Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: call.id, result })))));
      } else if (frame.kind === HC_FRAME.CREDIT) {
        log.push(`credit:${frame.payload.readUInt32LE(0)}`);
      }
    }
    return true;
  };
  socket.destroy = () => undefined;
  socket.push = (payload) => socket.emit("data", encodeFrame(CHANNEL, HC_FRAME.DATA, payload));
  return socket;
}

describe("herdr attach credit flow (model TerminalAttach)", () => {
  it("one credit per chunk, after the runtime took it, in order, with no loss or duplication", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.record({ size: fc.integer({ min: 1, max: 64 }), throws: fc.boolean() }), { minLength: 1, maxLength: 20 }),
      async (chunks) => {
        const log: string[] = [];
        // One socket per connection; the attach stream is on the one dialed last.
        let core!: ReturnType<typeof scriptedCore>;
        const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/unused.sock", homePath: "/", mode: { managed: false }, openSocket: () => (core = scriptedCore(log)) });
        const rendered: number[] = [];
        let index = 0;
        const attachment = await adapter.openAttachment(SESSION, {
          paneId: "terminal_1",
          internalName: TAB,
          size: { cols: 80, rows: 24 },
          onData: (data) => {
            const chunk = chunks[index]!;
            rendered.push(data.byteLength);
            log.push(`render:${index}`);
            index += 1;
            if (chunk.throws) throw new Error("renderer failed");
          },
          onExit: () => undefined,
        });
        for (const chunk of chunks) {
          core.push(Buffer.alloc(chunk.size, 0x61));
        }
        await new Promise((done) => setImmediate(done));
        expect(rendered).toEqual(chunks.map((chunk) => chunk.size));
        const credits = log.filter((entry) => entry.startsWith("credit:")).map((entry) => Number(entry.slice(7)));
        expect(credits).toEqual(chunks.map((chunk) => chunk.size));
        // Each credit comes after its own render.
        for (let i = 0; i < chunks.length; i += 1) {
          expect(log.indexOf(`render:${i}`)).toBeLessThan(log.findIndex((entry, at) => entry.startsWith("credit:") && log.slice(0, at + 1).filter((e) => e.startsWith("credit:")).length === i + 1));
        }
        await attachment.close();
        adapter.close();
      },
    ), { numRuns: 60 });
  });
});
