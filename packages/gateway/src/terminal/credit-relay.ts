// Per-viewer credit flow control for `/ws/terminal/tab` (spec 2772
// agent-status S7, P7), after herdr-core's stream credit (Apache-2.0, see NOTICE):
// a viewer gets output only while it has credit, held output is bounded, and a
// viewer that falls too far behind gets an authoritative screen instead of the
// backlog. One relay per attachment; it never blocks other viewers, input or the
// runtime stream, which the session keeps draining.
import { randomBytes } from "node:crypto";

export const TERMINAL_CREDIT_DEFAULTS = {
  /** Bytes a viewer may have delivered but not yet consumed (herdr-core: 256 KiB). */
  window: 256 * 1024,
  /** Output held for a viewer without credit; past it the gap is resynced. */
  bufferBytes: 1024 * 1024,
  /** Strictly more than this behind is "behind" (herdr-core's 4 MiB repaint rule). */
  repaintAfterBytes: 4 * 1024 * 1024,
} as const;

export type TerminalCreditResyncReason = "behind" | "history-unavailable";

export interface TerminalCreditOffer {
  attachment: string;
  window: number;
  bufferBytes: number;
  repaintAfterBytes: number;
}

type Frame = { type: string } & Record<string, unknown>;

export interface TerminalCreditRelay {
  offer(): TerminalCreditOffer;
  generation(): number;
  /** Every frame for the viewer goes through here, in order. Output is charged; other frames are free. */
  forward(frame: Frame): void;
  /** A viewer's cumulative consumed offset for its attachment and generation. */
  ack(input: { attachment: string; generation: number; consumed: number }): void;
  /** The session replaced the stream with an authoritative screen: fresh credit and offsets. */
  beginGeneration(): number;
  state(): { outstanding: number; held: number; overflowed: boolean; behind: number };
}

const encoder = new TextEncoder();
/** Frames held at most per viewer, however small, so a flood of tiny frames is bounded too. */
export const TERMINAL_CREDIT_MAX_HELD_FRAMES = 4_096;
/**
 * Frames that must stay in order with output: replay boundaries and exit.
 * Every other control frame (size, scroll state, pong) goes out at once.
 */
const ORDERED_WITH_OUTPUT = new Set(["output", "replay-start", "replay-evicted", "replay-gap", "snapshot", "replay-end", "exit"]);

function outputBytes(frame: Frame): number {
  return typeof frame.data === "string" ? encoder.encode(frame.data).byteLength : 0;
}

export function createTerminalCreditRelay(options: Partial<typeof TERMINAL_CREDIT_DEFAULTS> & {
  send(frame: Frame): void;
  /** Ask the session for an authoritative screen; it calls `beginGeneration` when it starts one. */
  resync(reason: TerminalCreditResyncReason): void;
}): TerminalCreditRelay {
  const limits = {
    window: options.window ?? TERMINAL_CREDIT_DEFAULTS.window,
    bufferBytes: options.bufferBytes ?? TERMINAL_CREDIT_DEFAULTS.bufferBytes,
    repaintAfterBytes: options.repaintAfterBytes ?? TERMINAL_CREDIT_DEFAULTS.repaintAfterBytes,
  };
  const attachment = randomBytes(12).toString("base64url");
  let generation = 0;
  let sent = 0;
  let acked = 0;
  let queue: Array<{ frame: Frame; bytes: number }> = [];
  let held = 0;
  let overflowed = false;
  let behind = 0;
  let resyncRequested = false;

  const outstanding = () => sent - acked;

  const deliver = (frame: Frame, bytes: number) => {
    if (frame.type === "output") {
      sent += bytes;
      options.send({ ...frame, end: sent });
    } else {
      options.send(frame);
    }
  };

  const canSend = (bytes: number) => bytes === 0 || outstanding() === 0 || outstanding() + bytes <= limits.window;

  const flush = () => {
    while (queue.length > 0 && canSend(queue[0]!.bytes)) {
      const next = queue.shift()!;
      held -= next.bytes;
      deliver(next.frame, next.bytes);
    }
  };

  const maybeResync = () => {
    if (!overflowed || resyncRequested || outstanding() >= limits.window) return;
    resyncRequested = true;
    options.resync(behind > limits.repaintAfterBytes ? "behind" : "history-unavailable");
  };

  return {
    offer: () => ({ attachment, ...limits }),
    generation: () => generation,
    forward(frame) {
      const bytes = frame.type === "output" ? outputBytes(frame) : 0;
      if (overflowed) {
        // The screen will be replaced: count what the viewer misses, pass control frames.
        if (frame.type === "output") behind += bytes;
        else options.send(frame);
        return;
      }
      if (!ORDERED_WITH_OUTPUT.has(frame.type) || (queue.length === 0 && canSend(bytes))) {
        deliver(frame, bytes);
        return;
      }
      if (held + bytes > limits.bufferBytes || queue.length >= TERMINAL_CREDIT_MAX_HELD_FRAMES) {
        // Past the local buffer the runtime has no byte history to replay (its attach
        // is snapshot-based), so the gap can only be closed with an authoritative screen.
        overflowed = true;
        behind = held + bytes;
        const control = queue.filter((entry) => entry.frame.type !== "output");
        queue = [];
        held = 0;
        for (const entry of control) options.send(entry.frame);
        if (frame.type !== "output") options.send(frame);
        maybeResync();
        return;
      }
      queue.push({ frame, bytes });
      held += bytes;
    },
    ack(input) {
      if (input.attachment !== attachment || input.generation !== generation) return;
      // Duplicates and stale offsets add nothing; an offset past what was sent is rejected.
      if (!Number.isSafeInteger(input.consumed) || input.consumed <= acked || input.consumed > sent) return;
      acked = input.consumed;
      flush();
      maybeResync();
    },
    beginGeneration() {
      generation += 1;
      sent = 0;
      acked = 0;
      queue = [];
      held = 0;
      overflowed = false;
      behind = 0;
      resyncRequested = false;
      return generation;
    },
    state: () => ({ outstanding: outstanding(), held, overflowed, behind }),
  };
}
