import { createConnection } from "node:net";
import type { Duplex } from "node:stream";

import { CoreHello, CoreStatus, TerminalFactsList, type LinkStatus, type TerminalFacts } from "@mos/contracts";

import { encodeFrame, FrameReader, LineReader, type Frame } from "./frames.ts";

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  onReply: ((result: unknown) => void) | undefined;
};

export type ChannelSink = {
  readonly resize?: (cols: number, rows: number) => void;
  readonly data: (payload: Buffer) => void;
  readonly closed: (payload: Buffer) => void;
};

const maxPending = 256;
const rpcTimeoutMs = 10_000;

const hello = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "hello",
  params: { framed: true, generation: 1, features: ["core.status", "terminals.facts"] },
});

export class CoreLink {
  private socket: Duplex | null = null;
  private nextId = 2;
  private readonly pending = new Map<number, Pending>();
  private readonly channels = new Map<number, ChannelSink>();
  status: LinkStatus = { state: "connecting", computerId: null, core: null };
  facts: readonly TerminalFacts[] = [];
  fullHistory = false;
  private readonly subscribers = new Set<() => void>();
  followFacts(receive: () => void) {
    this.subscribers.add(receive);
    return () => this.subscribers.delete(receive);
  }
  private publishFacts() {
    for (const receive of this.subscribers) receive();
  }

  constructor(
    private readonly onStatus: (status: LinkStatus) => void,
    private readonly onLost: () => void,
  ) {}

  connect(socketPath: string) {
    const socket = createConnection(socketPath);
    socket.setNoDelay(true);
    socket.on("connect", () => socket.write(`${hello}\n`));
    this.adopt(socket);
  }

  connectStream(stream: Duplex) {
    this.adopt(stream);
    stream.write(`${hello}\n`);
  }

  private adopt(socket: Duplex) {
    this.disconnect();
    this.publish({ state: "connecting", computerId: null, core: null });
    this.socket = socket;
    const lines = new LineReader();
    const frames = new FrameReader();
    let framed = false;
    socket.on("data", (chunk: Buffer) => {
      try {
        if (framed) return this.receive(frames.push(chunk));
        const got = lines.push(chunk);
        if (!got) return;
        framed = true;
        this.greet(got.line);
        if (got.rest.byteLength > 0) this.receive(frames.push(got.rest));
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        console.error("terminal link: dropping core connection", error.message);
        socket.destroy();
      }
    });
    socket.on("error", (error) => console.error("terminal link: core socket", error.message));
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.fail();
      this.onLost();
    });
  }

  disconnect() {
    const socket = this.socket;
    this.socket = null;
    socket?.destroy();
    this.fail();
  }

  markUnavailable() {
    this.publish({ state: "unavailable", computerId: null, core: null });
  }

  request(method: string, params: unknown, onReply?: (result: unknown) => void): Promise<unknown> {
    const socket = this.socket;
    if (!socket || this.status.state !== "ready") return Promise.reject(new RpcError(-32000, "unavailable"));
    if (this.pending.size >= maxPending) return Promise.reject(new RpcError(-32000, "busy"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError(-32000, "timed out"));
      }, rpcTimeoutMs);
      this.pending.set(id, { resolve, reject, timer, onReply });
      socket.write(encodeFrame(0, 0, Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }))));
    });
  }

  bind(channel: number, sink: ChannelSink) {
    this.channels.set(channel, sink);
  }

  unbind(channel: number) {
    this.channels.delete(channel);
  }

  send(channel: number, kind: number, payload: Uint8Array) {
    this.socket?.write(encodeFrame(channel, kind, payload));
  }

  private greet(line: string) {
    const reply: unknown = JSON.parse(line);
    const result = typeof reply === "object" && reply !== null ? Reflect.get(reply, "result") : undefined;
    const parsed = CoreHello.safeParse(result);
    if (!parsed.success) {
      this.publish({ state: "incompatible", computerId: null, core: null });
      this.socket?.destroy();
      return;
    }
    this.fullHistory = parsed.data.features.includes("terminals.full-history");
    this.publish({ state: "ready", computerId: parsed.data.computerId, core: null });
  }

  private receive(frames: Frame[]) {
    for (const frame of frames) {
      if (frame.channel !== 0) {
        const sink = this.channels.get(frame.channel);
        if (frame.kind === 0) sink?.data(frame.payload);
        else if (frame.kind === 3 && frame.payload.length === 4)
          sink?.resize?.(frame.payload.readUInt16LE(0), frame.payload.readUInt16LE(2));
        else if (frame.kind === 2) {
          this.channels.delete(frame.channel);
          sink?.closed(frame.payload);
        }
        continue;
      }
      const message: unknown = JSON.parse(frame.payload.toString("utf8"));
      if (typeof message !== "object" || message === null) continue;
      if (Reflect.get(message, "method") === "core.status") {
        const core = CoreStatus.safeParse(Reflect.get(message, "params"));
        if (core.success) this.publish({ ...this.status, core: core.data });
        continue;
      }
      if (Reflect.get(message, "method") === "terminals.facts") {
        const facts = TerminalFactsList.safeParse(Reflect.get(message, "params"));
        if (facts.success) {
          this.facts = facts.data.terminals;
          this.publishFacts();
        }
        continue;
      }
      const id = Reflect.get(message, "id");
      const pending = typeof id === "number" ? this.pending.get(id) : undefined;
      if (!pending || typeof id !== "number") continue;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      const error: unknown = Reflect.get(message, "error");
      if (typeof error === "object" && error !== null) {
        const code = Reflect.get(error, "code");
        pending.reject(new RpcError(typeof code === "number" ? code : -32000, "rejected"));
      } else {
        const result: unknown = Reflect.get(message, "result");
        pending.onReply?.(result);
        pending.resolve(result);
      }
    }
  }

  private fail() {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new RpcError(-32000, "unavailable"));
    }
    this.pending.clear();
    const sinks = [...this.channels.values()];
    this.channels.clear();
    for (const sink of sinks) sink.closed(Buffer.alloc(0));
    if (this.facts.length > 0) {
      this.facts = [];
      this.publishFacts();
    }
    if (this.status.state === "ready") this.publish({ state: "connecting", computerId: null, core: null });
  }

  private publish(status: LinkStatus) {
    this.status = status;
    this.onStatus(status);
  }
}
