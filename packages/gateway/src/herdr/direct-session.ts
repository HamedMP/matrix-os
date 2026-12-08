import { encodeCredit, encodeFrame, HC_FRAME, type HcFrame } from "@matrix-os/herdr-core-client/protocol";
import {
  AttachResult, ClientHello, CoreEvent, DIRECT_METHODS, HERDR_DIRECT_MAX_FRAME, RpcEnvelope, SubscriptionResult,
  isDirectMethod, isMatrixTerminalFor, matrixTerminals, parseMethodParams, readDirectFrame, selectMatrixLabels,
  validViewerStreamFrame, type DirectMethod,
} from "./direct-allowlist.js";
import { openDirectCore, type DirectCoreSocket } from "./direct-core.js";

const MAX_CLIENT_CALLS = 16;
const MAX_CHANNELS = 32;
const MAX_EVENT_CHECKS = 32;
const MAX_EVENT_BYTES = 2 * HERDR_DIRECT_MAX_FRAME;
const HELLO_TIMEOUT_MS = 5_000;
const HELLO_FRAME_LIMIT = 1024;
const WAIT_REPLY_TIMEOUT_MS = 65_000;

type Stream = { kind: "attach" } | { kind: "events"; terminal?: string };

export function createDirectSession(options: {
  openCore(): DirectCoreSocket;
  send(data: Buffer | string): void;
  close(code: number, reason: string): void;
}) {
  // Streams belong only to this WebSocket's Unix-socket connection.
  const channels = new Map<number, Stream>();
  // Bounded by MAX_CLIENT_CALLS; entries are released by replies or on close.
  const requests = new Set<number>();
  let core: ReturnType<typeof openDirectCore> | undefined;
  let ready = false;
  let closed = false;
  let checkingEvents = 0;
  let checkingBytes = 0;
  let pendingEvent = Promise.resolve();
  const helloTimer = setTimeout(() => close(1008, "invalid_frame"), HELLO_TIMEOUT_MS);
  helloTimer.unref();

  function close(code: number, reason: string) {
    if (closed) return;
    closed = true;
    clearTimeout(helloTimer);
    channels.clear();
    requests.clear();
    core?.close();
    options.close(code, reason);
  }

  function send(data: Buffer | string) {
    if (closed) return;
    if (typeof data !== "string" && data.length > HERDR_DIRECT_MAX_FRAME) {
      close(1009, "frame_too_large");
      return;
    }
    options.send(data);
  }

  const sendReply = (id: number, reply: object) => {
    requests.delete(id);
    send(encodeFrame(0, HC_FRAME.DATA, Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, ...reply }))));
  };
  const forbidden = (id: number) => sendReply(id, { error: { code: 403, message: "forbidden" } });
  const unavailable = (id: number) => sendReply(id, { error: { code: 503, message: "runtime_unavailable" } });

  function checkTerminal(terminal: string, receive: (result?: unknown) => void) {
    core?.call("terminal.get", { terminal }, (reply) => {
      receive(reply.ok && isMatrixTerminalFor(reply.result, terminal) ? reply.result : undefined);
    });
  }

  function recordChannel(channel: number, stream: Stream): boolean {
    if (channels.has(channel)) {
      close(1011, "runtime_unavailable");
      return false;
    }
    if (channels.size >= MAX_CHANNELS) {
      core?.write(encodeFrame(channel, HC_FRAME.CLOSE, Buffer.alloc(0)));
      return false;
    }
    channels.set(channel, stream);
    return true;
  }

  function handleResult(id: number, method: DirectMethod, terminal: string | undefined, result: unknown) {
    if (method === "terminal.list") {
      sendReply(id, { result: { terminals: matrixTerminals(result) } });
      return;
    }
    if (method === "events.subscribe") {
      const snapshot = SubscriptionResult.parse(result);
      if (!recordChannel(snapshot.channel, { kind: "events", terminal })) { unavailable(id); return; }
      sendReply(id, { result: {
        channel: snapshot.channel, seq: snapshot.seq,
        terminals: matrixTerminals(snapshot).filter((entry) => isMatrixTerminalFor(entry, terminal)),
      } });
      return;
    }
    if (method === "terminal.attach") {
      const attached = AttachResult.parse(result);
      if (!isMatrixTerminalFor(attached.terminal, terminal)) {
        if (channels.has(attached.channel)) close(1011, "runtime_unavailable");
        else core?.write(encodeFrame(attached.channel, HC_FRAME.CLOSE, Buffer.alloc(0)));
        forbidden(id);
        return;
      }
      if (!recordChannel(attached.channel, { kind: "attach" })) { unavailable(id); return; }
    }
    sendReply(id, { result });
  }

  function processRpc(payload: Buffer) {
    const { id, method, params: raw } = RpcEnvelope.parse(JSON.parse(payload.toString("utf8")));
    if (requests.has(id)) { close(1008, "invalid_frame"); return; }
    if (!isDirectMethod(method)) { forbidden(id); return; }
    // The discriminated method schema is validated before any core request.
    const parsed = parseMethodParams(method, raw);
    if (!parsed.success) { close(1008, "invalid_frame"); return; }
    if (requests.size >= MAX_CLIENT_CALLS) { unavailable(id); return; }
    requests.add(id);
    const input = parsed.data;
    const terminal = "terminal" in input ? input.terminal : undefined;
    const forward = () => {
      const filtered = method === "terminal.list" || method === "events.subscribe"
        ? { ...input, labels: selectMatrixLabels("labels" in input ? input.labels : undefined) }
        : input;
      // Explicit limits on waits also bound long-lived work in the core.
      const bounded = method === "terminal.wait" || method === "terminal.interrupt" || (method === "terminal.send" && "wait" in input && input.wait)
        ? { timeout: method === "terminal.interrupt" ? 10 : 30, ...filtered }
        : filtered;
      core?.call(method, bounded, (reply) => {
        if (!reply.ok) { unavailable(id); return; }
        handleResult(id, method, terminal, reply.result);
      }, WAIT_REPLY_TIMEOUT_MS);
    };
    if (terminal !== undefined) {
      checkTerminal(terminal, (entry) => {
        if (entry === undefined) { forbidden(id); return; }
        if (method === "terminal.get") sendReply(id, { result: entry });
        else forward();
      });
    } else {
      forward();
    }
  }

  function processEvent(frame: HcFrame, stream: Extract<Stream, { kind: "events" }>) {
    if (checkingEvents >= MAX_EVENT_CHECKS || checkingBytes + frame.payload.length > MAX_EVENT_BYTES) {
      close(1011, "runtime_unavailable");
      return;
    }
    const event = CoreEvent.safeParse(JSON.parse(frame.payload.toString("utf8")));
    // An overflow notification requires a new filtered snapshot.
    if (!event.success) { close(1011, "runtime_unavailable"); return; }
    checkingEvents += 1;
    checkingBytes += frame.payload.length;
    pendingEvent = pendingEvent.then(() => new Promise<void>((resolve) => {
      if (closed || channels.get(frame.channel) !== stream) { resolve(); return; }
      checkTerminal(event.data.params.terminal, (entry) => {
        if (channels.get(frame.channel) === stream) {
          if (entry !== undefined && (!stream.terminal || stream.terminal === event.data.params.terminal)) {
            send(encodeFrame(frame.channel, frame.kind, frame.payload));
          } else {
            // The client never consumed this frame, so give its credit back here.
            core?.write(encodeCredit(frame.channel, frame.payload.length));
          }
        }
        resolve();
      });
    })).catch((error: unknown) => {
      console.warn("[herdr-direct] event forwarding failed", error instanceof Error ? error.constructor.name : "UnknownError");
      close(1011, "runtime_unavailable");
    }).finally(() => {
      checkingEvents -= 1;
      checkingBytes -= frame.payload.length;
    });
  }

  function processCoreStream(frame: HcFrame) {
    const stream = channels.get(frame.channel);
    if (!stream) return;
    if (frame.kind === HC_FRAME.CLOSE) {
      channels.delete(frame.channel);
      send(encodeFrame(frame.channel, frame.kind, frame.payload));
      return;
    }
    if (stream.kind === "events" && frame.kind === HC_FRAME.DATA) {
      processEvent(frame, stream);
      return;
    }
    send(encodeFrame(frame.channel, frame.kind, frame.payload));
  }

  function processClient(data: string | ArrayBuffer) {
    if (closed) return;
    const length = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
    if (length > HERDR_DIRECT_MAX_FRAME) { close(1009, "frame_too_large"); return; }
    try {
      if (!core && typeof data === "string" && length <= HELLO_FRAME_LIMIT) {
        const hello = ClientHello.parse(JSON.parse(data));
        core = openDirectCore({
          socket: options.openCore(),
          hello(version) {
            clearTimeout(helloTimer);
            ready = true;
            send(JSON.stringify({
              jsonrpc: "2.0", id: hello.id,
              result: { version, generation: 1, framed: true, features: [], methods: DIRECT_METHODS },
            }) + "\n");
          },
          stream: processCoreStream,
          failed: () => close(1011, "runtime_unavailable"),
        });
        return;
      }
      if (!ready || typeof data === "string") { close(1008, "invalid_frame"); return; }
      const frame = readDirectFrame(data);
      if (!frame) { close(1008, "invalid_frame"); return; }
      if (frame.channel === 0 && frame.kind === HC_FRAME.DATA) { processRpc(frame.payload); return; }
      const stream = channels.get(frame.channel);
      if (!stream || !validViewerStreamFrame(frame, stream.kind === "events")) { close(1008, "invalid_frame"); return; }
      if (frame.kind === HC_FRAME.CLOSE) channels.delete(frame.channel);
      core?.write(Buffer.from(data));
    } catch (error: unknown) {
      if (error instanceof SyntaxError || error instanceof Error && error.name === "ZodError") {
        close(1008, "invalid_frame");
      } else {
        console.warn("[herdr-direct] connection failed", error instanceof Error ? error.constructor.name : "UnknownError");
        close(1011, "runtime_unavailable");
      }
    }
  }

  return { close, message: processClient };
}
