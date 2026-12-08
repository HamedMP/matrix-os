import type { StreamFrame } from "@matrix-os/contracts/public-api";

const MAX_LIVE_FRAMES = 256;
const MAX_QUEUED_BYTES = 512 * 1024;
const encoder = new TextEncoder();
const heartbeat = encoder.encode("event: heartbeat\ndata: {}\n\n");
const resync = encoder.encode('event: resync_required\ndata: {"type":"resync_required"}\n\n');

export type EventFrame<E = unknown> = Extract<StreamFrame<E>, { type: "event" }>;

function encodeCursorFrame(frame: Exclude<StreamFrame<unknown>, { type: "resync_required" }>): Uint8Array {
  return encoder.encode(`event: ${frame.type}\nid: ${frame.cursor}\ndata: ${JSON.stringify(frame)}\n\n`);
}

export interface StreamSubscriberOptions {
  signal: AbortSignal;
  replay: Iterable<StreamFrame<unknown>>;
  cleanup(): void | Promise<void>;
  onBackpressureClose(): void;
}

/** One body with zero implicit buffering. Only a transport pull can consume a frame. */
export function createStreamSubscriber(options: StreamSubscriberOptions) {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let replay: Iterator<StreamFrame<unknown>> | undefined = options.replay[Symbol.iterator]();
  const live: Uint8Array[] = [];
  let liveBytes = 0;
  let waiting = false;
  let heartbeatPending = true;
  let lastProgress = Date.now();
  let cleanup: Promise<void> | undefined;

  function close() {
    if (cleanup) return cleanup;
    cleanup = Promise.resolve().then(options.cleanup).catch((error: unknown) => {
      console.warn("[public-api] stream cleanup failed", error instanceof Error ? error.name : "UnknownError");
    });
    options.signal.removeEventListener("abort", end);
    replay = undefined;
    live.length = 0;
    liveBytes = 0;
    return cleanup;
  }

  function end() {
    if (!cleanup) {
      close();
      controller.close();
      options.onBackpressureClose();
    }
    return cleanup!;
  }

  function deliver() {
    if (!waiting || cleanup) return;
    const next = replay?.next();
    if (next?.done) replay = undefined;
    let bytes: Uint8Array | undefined;
    if (next && !next.done) {
      bytes = next.value.type === "resync_required" ? resync : encodeCursorFrame(next.value);
      if (bytes.byteLength > MAX_QUEUED_BYTES) {
        end();
        return;
      }
    } else {
      bytes = live.shift();
      if (bytes) liveBytes -= bytes.byteLength;
      else if (heartbeatPending) bytes = heartbeat;
    }
    if (!bytes) return;
    waiting = false;
    heartbeatPending = false;
    lastProgress = Date.now();
    controller.enqueue(bytes);
  }

  const body = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    pull() {
      waiting = true;
      deliver();
    },
    cancel: close,
  }, { highWaterMark: 0 });

  if (options.signal.aborted) end();
  else options.signal.addEventListener("abort", end, { once: true });

  return {
    body,
    end,
    get closed() { return cleanup !== undefined; },
    get lastProgress() { return lastProgress; },
    send(frame: EventFrame) {
      if (cleanup) return;
      const bytes = encodeCursorFrame(frame);
      if (live.length >= MAX_LIVE_FRAMES || liveBytes + bytes.byteLength > MAX_QUEUED_BYTES) {
        end();
        return;
      }
      live.push(bytes);
      liveBytes += bytes.byteLength;
      deliver();
    },
    heartbeat() {
      heartbeatPending = true;
      deliver();
    },
  };
}
