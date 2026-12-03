import {
  APP_OS_HOST_TIMEOUT_MS, APP_OS_OPERATIONS, APP_OS_STREAMS_PER_DOCUMENT,
  AppOsClientFrameSchema, AppOsError, AppOsServerFrameSchema, MAX_APP_OS_SEND_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES,
  appOsUtf8Bytes, createAppOsChunkAssembler, isAppOsOperationName,
  type AppOsClientFrame, type AppOsCloseReason, type AppOsErrorBody, type AppOsServerFrame, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import { z } from "zod/v4";

/** The gateway evicts a socket after 90 s without a ping. A background tab may delay a timer to 60 s. */
export const APP_OS_PING_MS = 30_000;

type Handlers = Parameters<AppOsTransport["open"]>[2];
export type AppOsHostStream = Awaited<ReturnType<AppOsTransport["open"]>>;

/** What a host's WebSocket has to offer: the browser's and Node's both do. */
export type AppOsWebSocket = Pick<WebSocket, "readyState" | "bufferedAmount" | "send" | "close" | "onmessage" | "onclose" | "onerror">;
const SOCKET_OPEN = 1;

/** A refused `open`, with the installation that a later approval must name. */
export class AppOsOpenError extends AppOsError {
  constructor(readonly body: AppOsErrorBody) { super(body.code, body.scope); }
}

/** A JSON copy of an app's payload within the published limit. */
export function boundedAppOsInput(value: unknown, maxBytes: number): unknown {
  const text = JSON.stringify(value);
  if (text === undefined) throw new AppOsError("invalid_request");
  if (appOsUtf8Bytes(text) > maxBytes) throw new AppOsError("too_large");
  return JSON.parse(text) as unknown;
}

/**
 * The event as it came, with the values its schema fixes, such as error text.
 * A field this host does not know stays, so a newer gateway can add one.
 */
function withCheckedFields(value: unknown, checked: unknown): unknown {
  if (Array.isArray(value) && Array.isArray(checked)) return value.map((item, index) => withCheckedFields(item, checked[index]));
  if (typeof value !== "object" || value === null || typeof checked !== "object" || checked === null) return checked;
  const known = new Map(Object.entries(checked));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, known.has(key) ? withCheckedFields(item, known.get(key)) : item]));
}

/** Of an operation this host does not know. The gateway checked it; the app checks it again. */
const UnknownEventSchema = z.unknown();

function encodeFrame(frame: AppOsClientFrame): string {
  const parsed = AppOsClientFrameSchema.safeParse(frame);
  if (!parsed.success) throw new AppOsError("invalid_request");
  return JSON.stringify(parsed.data);
}

/** What one document may have waiting on its connection, also from streams that closed since: a full buffer for each stream. */
const MAX_SOCKET_WAITING_BYTES = APP_OS_STREAMS_PER_DOCUMENT * MAX_APP_OS_STREAM_BUFFER_BYTES;
/** Sent frames closer together than this are counted as one. */
const SEND_GROUP_BYTES = 16 * 1024;

interface Waiting { bytes: number; next: Waiting | null }

/**
 * What one stream's page got and did not confirm, oldest first, so a page that
 * stopped reading loses that stream instead of filling the host. One event larger
 * than the limit, a snapshot, may wait besides. Each step takes the same time
 * however much waits.
 */
export function createUnreadOutput() {
  let first: Waiting | null = null;
  let last: Waiting | null = null;
  let bytesWaiting = 0;
  let snapshotWaiting = false;
  const isSnapshot = (bytes: number) => bytes > MAX_APP_OS_STREAM_BUFFER_BYTES;
  return {
    /** False when it does not fit. The stream then has to end. */
    add(bytes: number): boolean {
      if (isSnapshot(bytes)) {
        if (snapshotWaiting) return false;
        snapshotWaiting = true;
      } else {
        if (bytesWaiting + bytes > MAX_APP_OS_STREAM_BUFFER_BYTES) return false;
        bytesWaiting += bytes;
      }
      const entry: Waiting = { bytes, next: null };
      if (last) last.next = entry; else first = entry;
      last = entry;
      return true;
    },
    /** The page read the oldest one. */
    confirm(): void {
      if (!first) return;
      if (isSnapshot(first.bytes)) snapshotWaiting = false; else bytesWaiting -= first.bytes;
      first = first.next;
      if (!first) last = null;
    },
  };
}

interface Stream {
  id: string;
  handlers: Handlers;
  event: z.ZodType;
  assembler: ReturnType<typeof createAppOsChunkAssembler>;
  /** Runs from when the open was sent until its answer. */
  timer?: ReturnType<typeof setTimeout>;
  /** Its sent frames the connection may not have taken yet, each with where it ends in `sentBytes`. */
  unsent: { end: number; bytes: number }[];
  /** Present until the gateway answers the open. */
  opening: { resolve(stream: AppOsHostStream): void; reject(error: AppOsError): void } | null;
}

/**
 * The one WebSocket of an app document. It connects for the first subscription.
 * When it drops, every stream ends and the app decides whether to subscribe
 * again; only a new subscription reconnects.
 */
export function createAppOsSocket({ openSocket, advertises }: {
  /** A new WebSocket to `/ws/app-os` for this app, with the host's own credentials. */
  openSocket(signal: AbortSignal): Promise<AppOsWebSocket>;
  /** Whether the gateway named this operation. One this host does not know is then its to answer. */
  advertises(operation: string): boolean;
}) {
  const streams = new Map<string, Stream>();
  let connection: Promise<AppOsWebSocket> | null = null;
  /** The connected socket, once it is ready. */
  let live: AppOsWebSocket | null = null;
  let disconnect: (() => void) | null = null;
  const disposal = new AbortController();
  let nextId = 0;
  /** Everything ever given to a connection. `bufferedAmount` says how much of its end is still waiting. */
  let sentBytes = 0;

  function transmit(socket: AppOsWebSocket, frame: AppOsClientFrame, text = encodeFrame(frame)): void {
    if (socket.readyState !== SOCKET_OPEN) throw new AppOsError("unavailable");
    socket.send(text);
    sentBytes += appOsUtf8Bytes(text);
  }
  function waitingBytes(socket: AppOsWebSocket, stream: Stream): number {
    const taken = sentBytes - socket.bufferedAmount;
    while (stream.unsent[0] && stream.unsent[0].end <= taken) stream.unsent.shift();
    return stream.unsent.reduce((total, { bytes }) => total + bytes, 0);
  }
  function tellClosed(socket: AppOsWebSocket, id: string): void {
    if (socket.readyState === SOCKET_OPEN) transmit(socket, { type: "close", id });
  }

  function finish(stream: Stream, reason: AppOsCloseReason, error = new AppOsError("unavailable")): void {
    if (!streams.delete(stream.id)) return;
    clearTimeout(stream.timer);
    const { opening } = stream;
    stream.opening = null;
    if (opening) opening.reject(error);
    else stream.handlers.onClose(reason);
  }

  function fail(socket: AppOsWebSocket, stream: Stream): void {
    console.warn("[app-os] stream closed after an invalid frame");
    tellClosed(socket, stream.id);
    finish(stream, "unavailable");
  }

  function deliver(socket: AppOsWebSocket, stream: Stream, value: unknown): void {
    const event = stream.event.safeParse(value);
    if (stream.opening || !event.success) fail(socket, stream);
    else stream.handlers.onEvent(withCheckedFields(value, event.data));
  }

  /** The frame's type, or null when a bad frame cannot be tied to one stream, so the whole socket is unusable. */
  function receive(socket: AppOsWebSocket, raw: unknown): AppOsServerFrame["type"] | null {
    let value: unknown;
    try { value = typeof raw === "string" && raw.length <= MAX_APP_OS_STREAM_BUFFER_BYTES ? JSON.parse(raw) : null; }
    catch (error: unknown) { console.warn("[app-os] frame rejected", error instanceof Error ? error.name : "UnknownError"); }
    const parsed = AppOsServerFrameSchema.safeParse(value);
    if (!parsed.success) {
      const id = typeof value === "object" && value !== null && "id" in value ? value.id : undefined;
      const stream = typeof id === "string" ? streams.get(id) : undefined;
      if (stream) fail(socket, stream);
      return stream ? "event" : null;
    }
    const frame = parsed.data;
    if (!("id" in frame)) return frame.type;
    const stream = streams.get(frame.id);
    // A frame the gateway sent before it saw our close.
    if (!stream) return frame.type;
    switch (frame.type) {
      case "opened": {
        const { opening } = stream;
        if (!opening) { fail(socket, stream); break; }
        stream.opening = null;
        clearTimeout(stream.timer);
        opening.resolve(handle(socket, stream));
        break;
      }
      case "event": deliver(socket, stream, frame.event); break;
      case "chunk": {
        let result;
        try { result = stream.assembler.push(frame); }
        catch (error: unknown) {
          console.warn("[app-os] snapshot rejected", error instanceof Error ? error.name : "UnknownError");
          fail(socket, stream);
          break;
        }
        if (result.done) deliver(socket, stream, result.event);
        break;
      }
      case "closed": finish(stream, frame.reason); break;
      case "error":
        finish(stream, frame.error.code === "denied" || frame.error.code === "conflict" ? frame.error.code : "unavailable", new AppOsOpenError(frame.error));
        break;
    }
    return frame.type;
  }

  function handle(socket: AppOsWebSocket, stream: Stream): AppOsHostStream {
    return {
      send(frame) {
        if (!streams.has(stream.id)) throw new AppOsError("unavailable");
        const data = { type: "data" as const, id: stream.id, frame: boundedAppOsInput(frame, MAX_APP_OS_SEND_BYTES) };
        const text = encodeFrame(data);
        const bytes = appOsUtf8Bytes(text);
        if (waitingBytes(socket, stream) + bytes > MAX_APP_OS_STREAM_BUFFER_BYTES || socket.bufferedAmount + bytes > MAX_SOCKET_WAITING_BYTES) {
          tellClosed(socket, stream.id);
          finish(stream, "overflow");
          return;
        }
        transmit(socket, data, text);
        const last = stream.unsent.at(-1);
        if (last && last.bytes + bytes <= SEND_GROUP_BYTES) { last.bytes += bytes; last.end = sentBytes; }
        else stream.unsent.push({ end: sentBytes, bytes });
      },
      close() {
        if (!streams.has(stream.id)) return;
        tellClosed(socket, stream.id);
        finish(stream, "closed");
      },
    };
  }

  /** Has one deadline until the gateway says it is ready, whatever takes the time. */
  function connect(): Promise<AppOsWebSocket> {
    return new Promise((resolve, reject) => {
      const setup = new AbortController();
      let socket: AppOsWebSocket | null = null;
      let ended = false;
      let answered = true;
      const setupTimer = setTimeout(end, APP_OS_HOST_TIMEOUT_MS);
      const pingTimer = setInterval(() => {
        if (!socket || live !== socket) return;
        if (!answered || socket.readyState !== SOCKET_OPEN) { end(); return; }
        answered = false;
        transmit(socket, { type: "ping" });
      }, APP_OS_PING_MS);
      function end(error = new AppOsError("unavailable")): void {
        if (ended) return;
        ended = true;
        setup.abort();
        clearTimeout(setupTimer);
        clearInterval(pingTimer);
        connection = null;
        live = null;
        disconnect = null;
        socket?.close();
        reject(error);
        for (const stream of [...streams.values()]) finish(stream, disposal.signal.aborted ? "closed" : "unavailable", error);
      }
      disconnect = end;
      openSocket(setup.signal).then((opened) => {
        if (ended) { opened.close(); return; }
        socket = opened;
        opened.onclose = () => end();
        opened.onerror = () => end();
        opened.onmessage = (message: MessageEvent) => {
          if (ended) return;
          answered = true;
          const type = receive(opened, message.data);
          if (type === null) end();
          else if (type === "ready" && live === null) {
            live = opened;
            clearTimeout(setupTimer);
            resolve(opened);
          }
        };
      }).catch((error: unknown) => end(error instanceof AppOsError ? error : undefined));
    });
  }

  return {
    async open(operation: string, input: unknown, handlers: Handlers): Promise<AppOsHostStream> {
      if (disposal.signal.aborted) throw new AppOsError("unavailable");
      const definition = isAppOsOperationName(operation) ? APP_OS_OPERATIONS[operation] : null;
      if (definition ? definition.kind !== "subscribe" : !advertises(operation)) throw new AppOsError(definition ? "invalid_request" : "not_found");
      const event = definition?.kind === "subscribe" ? definition.event : UnknownEventSchema;
      if (streams.size >= APP_OS_STREAMS_PER_DOCUMENT) throw new AppOsError("busy");
      const payload = boundedAppOsInput(input ?? {}, MAX_APP_OS_SEND_BYTES);
      const id = `s${++nextId}`;
      return new Promise((resolve, reject) => {
        const stream: Stream = {
          id, handlers, event, assembler: createAppOsChunkAssembler(id), unsent: [], opening: { resolve, reject },
        };
        streams.set(id, stream);
        (connection ??= connect()).then((socket) => {
          if (!streams.has(id)) return;
          const frame: AppOsClientFrame = { type: "open", id, operation, input: payload };
          const text = encodeFrame(frame);
          if (socket.bufferedAmount + appOsUtf8Bytes(text) > MAX_SOCKET_WAITING_BYTES) throw new AppOsError("busy");
          transmit(socket, frame, text);
          stream.timer = setTimeout(() => {
            tellClosed(socket, id);
            finish(stream, "unavailable");
          }, APP_OS_HOST_TIMEOUT_MS);
        }).catch((error: unknown) => {
          finish(stream, "unavailable", error instanceof AppOsError ? error : new AppOsError("unavailable"));
        });
      });
    },
    dispose(): void {
      disposal.abort();
      disconnect?.();
      for (const stream of [...streams.values()]) finish(stream, "closed");
    },
  };
}
