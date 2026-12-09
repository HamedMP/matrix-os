// The viewer side of credit-v1 (spec 2772 P7): acknowledge output once xterm
// has written it, as one cumulative offset per animation frame, for the
// attachment and generation the gateway offered. Shared by Web and Electron.

export interface TerminalCreditOfferLike {
  attachment: string;
}

export interface TerminalCreditAck {
  attachment: string;
  generation: number;
  consumed: number;
}

export interface TerminalCreditAcker {
  /** The `attached` frame's offer; null for a gateway without credit. Starts generation 0. */
  offer(offer: TerminalCreditOfferLike | null): void;
  /** A `resync` frame: acks of earlier generations no longer count. */
  resync(generation: number): void;
  /** The generation output frames now belong to. */
  generation(): number;
  /** xterm finished writing a frame whose cumulative `end` is this, in this generation. */
  written(end: number, generation: number): void;
  dispose(): void;
}

export function createTerminalCreditAcker(options: {
  send(ack: TerminalCreditAck): void;
  requestFrame?: (callback: () => void) => number;
}): TerminalCreditAcker {
  const requestFrame = options.requestFrame ?? ((callback: () => void) => (typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(callback)
    : Number(setTimeout(callback, 16))));
  let attachment: string | null = null;
  let generation = 0;
  let written = 0;
  let sent = 0;
  let scheduled = false;
  let disposed = false;

  const flush = () => {
    scheduled = false;
    if (disposed || !attachment || written <= sent) return;
    sent = written;
    options.send({ attachment, generation, consumed: written });
  };

  return {
    offer(offer) {
      attachment = offer?.attachment ?? null;
      generation = 0;
      written = 0;
      sent = 0;
    },
    resync(next) {
      generation = next;
      written = 0;
      sent = 0;
    },
    generation: () => generation,
    written(end, at) {
      if (disposed || !attachment || at !== generation || end <= written) return;
      written = end;
      if (!scheduled) {
        scheduled = true;
        requestFrame(flush);
      }
    },
    dispose() {
      disposed = true;
      attachment = null;
    },
  };
}
