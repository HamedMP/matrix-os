import { parseStreamCursor, type StreamCursor, type StreamFrame } from "@matrix-os/contracts/public-api";
import type { ConnectionMonitor } from "./connection.js";

/**
 * Client side of the S5 cursor convention (spec 2773 S5).
 *
 * Delivers each event once and in order. It drops a repeat (seq at or below
 * the last delivered) and treats a different epoch or a skipped sequence on an
 * unfiltered stream as a gap. On a gap or `resync_required` it asks the
 * consumer to refetch its snapshot, which returns the cursor to resume from.
 * A dropped connection resumes from the last cursor with backoff.
 */
export interface StreamHandlers<E> {
  onOpen(): void;
  onFrame(frame: StreamFrame<E>): void;
  /** The connection ended. Never called after `close()`. */
  onClose(): void;
  /** The server refused the stream for good (unauthorized, denied, not found): stop, don't retry. */
  onFatal?(code: "unauthorized" | "denied" | "not_found"): void;
}
export interface StreamConnection { close(): void }
export type StreamConnector<E> = (after: StreamCursor | undefined, handlers: StreamHandlers<E>) => StreamConnection;

export interface SubscribeTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
const realTimers: SubscribeTimers = {
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export const RESUME_BACKOFF_INITIAL_MS = 250;
export const RESUME_BACKOFF_MAX_MS = 10_000;
const STABLE_CONNECTION_MS = 10_000;

export interface SubscribeOptions<E> {
  connect: StreamConnector<E>;
  /** Resume point, usually the cursor the consumer's snapshot returned. */
  after?: StreamCursor;
  onEvent(event: E, frame: { seq: number; cursor: StreamCursor }): void;
  /**
   * Refetch the snapshot after a gap. Resolve with the snapshot's cursor, or
   * undefined to start live. A rejection is retried with backoff.
   */
  resync(): Promise<StreamCursor | undefined>;
  /**
   * A subscription started without `after` learned the stream head: a snapshot read from
   * now on misses nothing, later changes arrive as events. Refetch your snapshot here if
   * you read it before subscribing (re-review 2 P1).
   */
  onLive?(): void;
  /** A server-filtered stream can skip sequences within an epoch. */
  sparse?: boolean;
  connection?: ConnectionMonitor;
  timers?: SubscribeTimers;
  /** The stream was refused for good; it will not reconnect. */
  onError?(code: "unauthorized" | "denied" | "not_found"): void;
}

export interface Subscription {
  /** The cursor of the last delivered event, the initial head, or the resume point. */
  cursor(): StreamCursor | undefined;
  close(): void;
}

export function subscribeWithResume<E>(options: SubscribeOptions<E>): Subscription {
  const timers = options.timers ?? realTimers;
  let cursor = options.after;
  let position = cursor ? parseStreamCursor(cursor) : null;
  let live: StreamConnection | null = null;
  let closed = false;
  let backoff = RESUME_BACKOFF_INITIAL_MS;
  let openedAt: number | undefined;
  let retryTimer: unknown = null;
  let resyncing = false;
  /** Increments per connection, so a late frame from an old socket is ignored. */
  let generation = 0;

  function drop() {
    generation += 1;
    // A snapshot or a short-lived HTTP 200 can succeed while the event stream is still failing.
    if (openedAt !== undefined && performance.now() - openedAt >= STABLE_CONNECTION_MS) {
      backoff = RESUME_BACKOFF_INITIAL_MS;
    }
    openedAt = undefined;
    const current = live;
    live = null;
    current?.close();
  }

  function schedule(action: () => void) {
    if (closed || retryTimer !== null) return;
    const delay = backoff;
    backoff = Math.min(backoff * 2, RESUME_BACKOFF_MAX_MS);
    retryTimer = timers.setTimeout(() => { retryTimer = null; action(); }, delay);
  }

  function open() {
    if (closed) return;
    drop();
    const mine = generation;
    const socket = options.connect(cursor, {
      onOpen() {
        if (mine !== generation) return;
        openedAt ??= performance.now();
        options.connection?.markAlive();
      },
      onFrame(frame) {
        if (mine !== generation || closed) return;
        options.connection?.markAlive();
        if (frame.type === "resync_required") return startResync();
        const parsed = parseStreamCursor(frame.cursor);
        if (!parsed) return startResync();
        if (frame.type === "cursor") {
          if (!position) {
            position = parsed;
            cursor = frame.cursor;
            options.onLive?.();
          }
          return;
        }
        if (!position || parsed.seq !== frame.seq) return startResync();
        if (position && parsed.epoch === position.epoch && parsed.seq <= position.seq) return;
        const contiguous = parsed.epoch === position.epoch && (options.sparse || parsed.seq === position.seq + 1);
        if (!contiguous) return startResync();
        position = parsed;
        cursor = frame.cursor;
        options.onEvent(frame.event, { seq: frame.seq, cursor: frame.cursor });
      },
      onClose() {
        if (mine !== generation || closed) return;
        drop();
        options.connection?.markLost();
        schedule(position ? open : startResync);
      },
      onFatal(code) {
        if (mine !== generation || closed) return;
        closed = true;
        live = null;
        options.onError?.(code);
      },
    });
    // Connectors may report a close or a replay gap before returning the socket.
    if (mine === generation && !closed) live = socket;
    else socket.close();
  }

  function startResync() {
    if (closed || resyncing) return;
    resyncing = true;
    drop();
    void options.resync().then((next) => {
      resyncing = false;
      if (closed) return;
      cursor = next;
      position = next ? parseStreamCursor(next) : null;
      open();
    }, (error: unknown) => {
      resyncing = false;
      console.warn("[matrix-client] snapshot refetch failed", error instanceof Error ? error.name : "UnknownError");
      schedule(startResync);
    });
  }

  open();
  return {
    cursor: () => cursor,
    close() {
      closed = true;
      if (retryTimer !== null) timers.clearTimeout(retryTimer);
      retryTimer = null;
      drop();
    },
  };
}
