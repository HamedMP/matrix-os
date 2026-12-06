import { EventEmitter } from "node:events";
import { fakeCore } from "./fixtures/fake-herdr-core";
import { LOCAL_TERMINAL_VERSION } from "@desktop/shared/local-terminals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectHc, HcCallError, HcProtocolError, HcVersionMismatchError } from "@matrix-os/herdr-core-client/client";
import { encodeFrame, HC_FRAME, HcFrameDecoder, HC_MAX_PAYLOAD } from "@matrix-os/herdr-core-client/protocol";

describe("herdr-core frame codec", () => {
  it("round-trips frames split at arbitrary byte boundaries", () => {
    const bytes = Buffer.concat([encodeFrame(0, 0, Buffer.from("{}")), encodeFrame(7, 0, Buffer.from("héllo")), encodeFrame(7, 2, Buffer.alloc(0))]);
    const decoder = new HcFrameDecoder();
    const frames = [...bytes].flatMap((byte) => decoder.push(Buffer.from([byte])));
    expect(frames.map((frame) => [frame.channel, frame.kind, frame.payload.toString("utf8")])).toEqual([[0, 0, "{}"], [7, 0, "héllo"], [7, 2, ""]]);
  });

  it("assembles a frame split over many reads without joining every read", () => {
    const payload = Buffer.alloc(256 * 1024, 0x61);
    const bytes = Buffer.concat([encodeFrame(3, HC_FRAME.DATA, payload), encodeFrame(3, HC_FRAME.CLOSE, Buffer.alloc(0))]);
    const decoder = new HcFrameDecoder();
    const concat = vi.spyOn(Buffer, "concat");
    const frames: Array<{ channel: number; kind: number; payload: Buffer }> = [];
    for (let offset = 0; offset < bytes.length; offset += 1_000) frames.push(...decoder.push(bytes.subarray(offset, offset + 1_000)));
    expect(concat).not.toHaveBeenCalled();
    concat.mockRestore();
    expect(frames.map((frame) => [frame.channel, frame.kind, frame.payload.length])).toEqual([[3, HC_FRAME.DATA, payload.length], [3, HC_FRAME.CLOSE, 0]]);
    expect(frames[0]!.payload.equals(payload)).toBe(true);
  });

  it("hands out whole frames as views of the read, and keeps them intact as more arrives", () => {
    const read = Buffer.concat([encodeFrame(1, HC_FRAME.DATA, Buffer.from("first")), encodeFrame(1, HC_FRAME.DATA, Buffer.from("sec"))]);
    const decoder = new HcFrameDecoder();
    const [first] = decoder.push(read.subarray(0, read.length - 2));
    expect(first!.payload.buffer).toBe(read.buffer);
    const [second] = decoder.push(read.subarray(read.length - 2));
    decoder.push(encodeFrame(1, HC_FRAME.DATA, Buffer.from("third")));
    expect([first!.payload.toString(), second!.payload.toString()]).toEqual(["first", "sec"]);
  });

  it("rejects a frame that claims more than the protocol cap", () => {
    const header = Buffer.alloc(9);
    header.writeUInt32LE(HC_MAX_PAYLOAD + 1, 5);
    expect(() => new HcFrameDecoder().push(header)).toThrow("frame too large");
  });

  // Fault detected (review, desktop link): the cap was checked only once a whole frame had
  // arrived, and every read joined the whole buffer again, so a 16 MiB frame sent in tiny
  // pieces froze the reader.
  it("refuses a frame over a caller's cap as soon as its header arrives", () => {
    const decoder = new HcFrameDecoder((channel) => (channel === 0 ? 1024 : Infinity));
    const header = encodeFrame(0, HC_FRAME.DATA, Buffer.alloc(2048)).subarray(0, 9);
    expect(() => decoder.push(header)).toThrow("frame too large");
    expect(new HcFrameDecoder((channel) => (channel === 0 ? 1024 : Infinity)).push(encodeFrame(3, HC_FRAME.DATA, Buffer.alloc(2048)))).toHaveLength(1);
  });

  it("reads a large frame sent in small pieces in time proportional to its size", () => {
    const frame = encodeFrame(5, HC_FRAME.DATA, Buffer.alloc(8 * 1024 * 1024, 1));
    const decoder = new HcFrameDecoder();
    const started = Date.now();
    const frames = [];
    for (let offset = 0; offset < frame.length; offset += 4096) frames.push(...decoder.push(frame.subarray(offset, offset + 4096)));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.payload.length).toBe(8 * 1024 * 1024);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("herdr-core client", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  async function connected() {
    const core = fakeCore();
    const connection = await connectHc({ open: () => core.socket, expectedVersion: LOCAL_TERMINAL_VERSION });
    return { core, connection };
  }

  it("handshakes in framed mode and reports the core version", async () => {
    const { core, connection } = await connected();
    expect(JSON.parse(core.sent.plain[0]!)).toMatchObject({ method: "hello", params: { framed: true } });
    expect(connection.version).toBe(LOCAL_TERMINAL_VERSION);
  });

  it("refuses a core of another version or generation without sending any other call", async () => {
    for (const options of [{ version: "0.1.20" }, { generation: 2 }]) {
      const core = fakeCore(options);
      await expect(connectHc({ open: () => core.socket, expectedVersion: LOCAL_TERMINAL_VERSION })).rejects.toBeInstanceOf(HcVersionMismatchError);
      expect(core.sent.calls).toEqual([]);
      expect(core.socket.destroyed).toBe(true);
    }
  });

  it("times out a silent core during the handshake", async () => {
    const socket = new EventEmitter() as never as { write(): void; destroy(): void; on: EventEmitter["on"] };
    socket.write = () => undefined; socket.destroy = () => undefined;
    const attempt = connectHc({ open: () => socket as never, expectedVersion: LOCAL_TERMINAL_VERSION, timeoutMs: 1_000 });
    const failure = expect(attempt).rejects.toThrow("did not answer");
    await vi.advanceTimersByTimeAsync(1_000);
    await failure;
  });

  it("matches replies to calls and reduces core errors to their stable kind", async () => {
    const { core, connection } = await connected();
    core.onCall((call) => {
      if (call.method === "terminal.list") core.reply(call.id, { result: { terminals: [] } });
      else core.reply(call.id, { error: { code: -32000, message: "no terminal \"/Users/x/secret\"", data: { kind: "not_found", hint: "…" } } });
    });
    await expect(connection.call("terminal.list", {})).resolves.toEqual({ terminals: [] });
    const failure = await connection.call("terminal.get", { terminal: "t9" }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HcCallError);
    expect((failure as HcCallError).kind).toBe("not_found");
    expect((failure as Error).message).not.toContain("secret");
  });

  it("times out an unanswered call and bounds calls in flight", async () => {
    const { connection } = await connected();
    const slow = expect(connection.call("terminal.list", {}, 500)).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(500);
    await slow;
    const flood = Array.from({ length: 64 }, () => connection.call("terminal.list", {}).catch(() => undefined));
    await expect(connection.call("terminal.list", {})).rejects.toThrow("busy");
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all(flood);
  });

  it("streams terminal bytes with credit, forwards input and resize, and closes cleanly", async () => {
    const { core, connection } = await connected();
    core.onCall((call) => core.reply(call.id, { result: { channel: 3, terminal: {} } }));
    const onData = vi.fn();
    const onClose = vi.fn();
    const stream = await connection.attach({ terminal: "t1", cols: 100, rows: 30 }, { onData, onClose });
    expect(core.sent.calls.at(-1)).toMatchObject({ method: "terminal.attach", params: { terminal: "t1", cols: 100, rows: 30 } });

    core.stream(3, HC_FRAME.DATA, Buffer.from("hello"));
    expect(onData).toHaveBeenCalledWith(Buffer.from("hello"), expect.any(Function));
    // No credit until the reader says it consumed the bytes; then exactly once.
    expect(core.sent.frames).toEqual([]);
    const consumed = onData.mock.calls[0]![1] as () => void;
    consumed();
    consumed();
    expect(core.sent.frames).toHaveLength(1);
    expect(core.sent.frames.at(-1)).toMatchObject({ channel: 3, kind: HC_FRAME.CREDIT });
    expect(core.sent.frames.at(-1)!.payload.readUInt32LE(0)).toBe(5);

    stream.write(Buffer.from("ls\r"));
    stream.resize(120, 40);
    expect(core.sent.frames.at(-2)).toMatchObject({ channel: 3, kind: HC_FRAME.DATA, payload: Buffer.from("ls\r") });
    expect([core.sent.frames.at(-1)!.payload.readUInt16LE(0), core.sent.frames.at(-1)!.payload.readUInt16LE(2)]).toEqual([120, 40]);

    stream.close();
    expect(core.sent.frames.at(-1)).toMatchObject({ channel: 3, kind: HC_FRAME.CLOSE });
    core.stream(3, HC_FRAME.DATA, Buffer.from("late"));
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("delivers output and the end of a terminal that arrive in the same read as the attach reply", async () => {
    const { core, connection } = await connected();
    core.onCall((call) => core.socket.emit("data", Buffer.concat([
      core.replyBytes(call.id, { result: { channel: 6 } }),
      encodeFrame(6, HC_FRAME.DATA, Buffer.from("history")),
      encodeFrame(6, HC_FRAME.CLOSE, Buffer.alloc(0)),
    ])));
    const onData = vi.fn();
    const onClose = vi.fn();
    await connection.attach({ terminal: "t1", cols: 80, rows: 24 }, { onData, onClose });
    expect(onData).toHaveBeenCalledWith(Buffer.from("history"), expect.any(Function));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("drops the connection when the core reuses an open channel or names one outside the protocol", async () => {
    const reused = await connected();
    reused.core.onCall((call) => reused.core.reply(call.id, { result: { channel: 3 } }));
    await reused.connection.attach({ terminal: "t1", cols: 80, rows: 24 }, { onData: vi.fn(), onClose: vi.fn() });
    await expect(reused.connection.attach({ terminal: "t2", cols: 80, rows: 24 }, { onData: vi.fn(), onClose: vi.fn() }))
      .rejects.toBeInstanceOf(HcProtocolError);
    expect(reused.core.socket.destroyed).toBe(true);

    const wide = await connected();
    wide.core.onCall((call) => wide.core.reply(call.id, { result: { channel: 2 ** 32 } }));
    await expect(wide.connection.attach({ terminal: "t1", cols: 80, rows: 24 }, { onData: vi.fn(), onClose: vi.fn() })).rejects.toThrow();
    expect(wide.core.sent.frames).toEqual([]);
  });

  it("closes the channel of an attach that answered after its call timed out", async () => {
    const { core, connection } = await connected();
    const attempt = expect(connection.attach({ terminal: "t1", cols: 80, rows: 24 }, { onData: vi.fn(), onClose: vi.fn() }))
      .rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(5_000);
    await attempt;
    core.reply(core.sent.calls.at(-1)!.id, { result: { channel: 9 } });
    expect(core.sent.frames.at(-1)).toMatchObject({ channel: 9, kind: HC_FRAME.CLOSE });
  });

  it("tells an unreadable handshake apart from a core of another version", async () => {
    for (const hello of [{ error: { code: -32601, message: "no" } }, { result: { version: 7 } }]) {
      const core = fakeCore({ hello });
      const failure = await connectHc({ open: () => core.socket, expectedVersion: LOCAL_TERMINAL_VERSION }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(HcProtocolError);
      expect(failure).not.toBeInstanceOf(HcVersionMismatchError);
    }
  });

  it("fails every pending call and closes every stream when the core disconnects", async () => {
    const { core, connection } = await connected();
    core.onCall((call) => { if (call.method === "terminal.attach") core.reply(call.id, { result: { channel: 4 } }); });
    const onClose = vi.fn();
    await connection.attach({ terminal: "t1", cols: 80, rows: 24 }, { onData: vi.fn(), onClose });
    const disconnected = vi.fn();
    connection.onDisconnect(disconnected);
    const pending = connection.call("terminal.list", {});
    core.socket.emit("close");
    await expect(pending).rejects.toThrow("disconnected");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(disconnected).toHaveBeenCalledTimes(1);
    await expect(connection.call("terminal.list", {})).rejects.toThrow("disconnected");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tells a listener added after the connection already ended", async () => {
    const { core, connection } = await connected();
    core.socket.emit("close");
    const disconnected = vi.fn();
    connection.onDisconnect(disconnected);
    expect(disconnected).toHaveBeenCalledTimes(1);
  });
});

// A core the app does not own (Herdr sessions on a Matrix computer, spec 651 J6)
// is accepted by rule, and what it prints before the handshake is not trusted.
describe("herdr-core client talking to a core it did not start", () => {
  it("accepts a core by rule instead of by exact version, and still refuses another generation", async () => {
    const seen: unknown[] = [];
    const newer = fakeCore({ hello: { result: { version: "0.1.20", generation: 1, framed: true, features: ["framed", "shell"], methods: ["terminal.list"], core: {} } } });
    const connection = await connectHc({ open: () => newer.socket, accepts: (hello) => { seen.push(hello); return true; } });
    expect(connection.version).toBe("0.1.20");
    expect(seen).toEqual([{ version: "0.1.20", generation: 1, features: ["framed", "shell"], methods: ["terminal.list"] }]);

    const refused = fakeCore({ version: "0.1.20" });
    await expect(connectHc({ open: () => refused.socket, accepts: () => false })).rejects.toBeInstanceOf(HcVersionMismatchError);
    expect(refused.sent.calls).toEqual([]);

    const generation = fakeCore({ generation: 2 });
    await expect(connectHc({ open: () => generation.socket, accepts: () => true })).rejects.toBeInstanceOf(HcVersionMismatchError);
    expect(generation.sent.calls).toEqual([]);
  });

  it("reports text printed before the handshake as a protocol error and stops", async () => {
    const socket = new EventEmitter() as EventEmitter & { write(data: Buffer | string): void; destroy(): void };
    const written: string[] = [];
    let destroyed = false;
    socket.write = (data) => { written.push(String(data)); queueMicrotask(() => socket.emit("data", Buffer.from("Welcome to the box!\n{\"id\":1}\n"))); };
    socket.destroy = () => { destroyed = true; };
    await expect(connectHc({ open: () => socket, accepts: () => true })).rejects.toBeInstanceOf(HcProtocolError);
    expect(destroyed).toBe(true);
    expect(written).toHaveLength(1);
  });
});
