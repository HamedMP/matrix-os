import { z } from "zod/v4";

/**
 * The S5 cursor convention every `subscribe` operation follows (spec 2773 S5).
 *
 * - Input takes `after?: cursor`. Without it, the first frame gives the current head.
 * - Each event carries a monotonic per-owner `seq`, and a cursor that names
 *   the log (`epoch`) and that seq.
 * - The server keeps a bounded replay window (≤ 10,000 events or 15 minutes).
 * - A cursor from another epoch (a restarted server) or older than the window
 *   gets one `resync_required` frame: the client refetches the snapshot, then
 *   resumes from the cursor the snapshot returned.
 *
 * Domains own their sequences; this module owns the rules.
 */
export const STREAM_REPLAY_MAX_EVENTS = 10_000;
export const STREAM_REPLAY_MAX_AGE_MS = 15 * 60_000;

export const StreamCursorSchema = z.string().min(3).max(64).regex(/^[A-Za-z0-9]{1,24}\.[0-9]{1,16}$/);
export type StreamCursor = z.infer<typeof StreamCursorSchema>;

export const StreamSubscribeInputSchema = z.strictObject({ after: StreamCursorSchema.optional() });

export const StreamFrameSchema = <E extends z.ZodType>(event: E) => z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("event"), seq: z.number().int().min(1), cursor: StreamCursorSchema, event }),
  z.strictObject({ type: z.literal("cursor"), cursor: StreamCursorSchema }),
  z.strictObject({ type: z.literal("resync_required") }),
]);
export type StreamFrame<E> = { type: "event"; seq: number; cursor: StreamCursor; event: E } | { type: "cursor"; cursor: StreamCursor } | { type: "resync_required" };

export function formatStreamCursor(epoch: string, seq: number): StreamCursor {
  return `${epoch}.${seq}`;
}

export function parseStreamCursor(cursor: string): { epoch: string; seq: number } | null {
  if (!StreamCursorSchema.safeParse(cursor).success) return null;
  const [epoch, seq] = cursor.split(".") as [string, string];
  const value = Number(seq);
  return Number.isSafeInteger(value) ? { epoch, seq: value } : null;
}

export interface StreamReplayLog<E> {
  readonly epoch: string;
  /** The cursor of the newest event, or of the empty log. A snapshot returns it. */
  head(): StreamCursor;
  append(event: E): StreamFrame<E> & { type: "event" };
  /**
   * Events after `after`, oldest first, or `resync_required` when `after` is
   * from another epoch, ahead of the log, or older than the window. Without
   * `after` there is nothing to replay: the caller starts live. The optional
   * limit bounds a page of replay, in stream order.
   */
  since(after: StreamCursor | undefined, limit?: number): { kind: "events"; frames: (StreamFrame<E> & { type: "event" })[] } | { kind: "resync_required" };
}

/** A bounded in-memory replay window. One per owner stream; the producer is its single writer. */
export function createStreamReplayLog<E>(options: {
  epoch: string;
  maxEvents?: number;
  maxAgeMs?: number;
  now?: () => number;
}): StreamReplayLog<E> {
  if (!/^[A-Za-z0-9]{1,24}$/.test(options.epoch)) throw new Error("Invalid stream epoch");
  const maxEvents = Math.max(1, Math.min(options.maxEvents ?? STREAM_REPLAY_MAX_EVENTS, STREAM_REPLAY_MAX_EVENTS));
  const maxAgeMs = Math.max(1, Math.min(options.maxAgeMs ?? STREAM_REPLAY_MAX_AGE_MS, STREAM_REPLAY_MAX_AGE_MS));
  const now = options.now ?? Date.now;
  const entries: { frame: StreamFrame<E> & { type: "event" }; at: number }[] = [];
  let seq = 0;
  /** Seq of the newest event that fell out of the window; a cursor at or before it cannot be served. */
  let droppedThrough = 0;

  function prune() {
    const cutoff = now() - maxAgeMs;
    while (entries.length > maxEvents || (entries.length > 0 && entries[0]!.at < cutoff)) {
      droppedThrough = entries.shift()!.frame.seq;
    }
  }

  return {
    epoch: options.epoch,
    head: () => formatStreamCursor(options.epoch, seq),
    append(event) {
      seq += 1;
      const frame = { type: "event" as const, seq, cursor: formatStreamCursor(options.epoch, seq), event };
      entries.push({ frame, at: now() });
      prune();
      return frame;
    },
    since(after, limit) {
      prune();
      if (after === undefined) return { kind: "events", frames: [] };
      const parsed = parseStreamCursor(after);
      if (!parsed || parsed.epoch !== options.epoch || parsed.seq > seq) return { kind: "resync_required" };
      // The event right after the cursor must still be held, unless the cursor is the head.
      if (parsed.seq < seq && parsed.seq < droppedThrough) return { kind: "resync_required" };
      const offset = parsed.seq - droppedThrough;
      return { kind: "events", frames: entries.slice(offset, limit === undefined ? undefined : offset + limit).map((entry) => entry.frame) };
    },
  };
}
