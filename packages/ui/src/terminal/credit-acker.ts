// The viewer side of credit-v1 (spec 2772 P7): acknowledge output once xterm
// has written it, as one cumulative offset per animation frame, for the
// attachment and generation the gateway offered. Shared by Web and Electron.
//
// A write callback can fire long after it was queued, even after a reconnect
// gave the viewer a new attachment that also starts at generation 0. Each
// callback therefore carries the token of the attachment and generation that
// sent its frame, and only a token for the current pair counts.

export interface TerminalCreditOfferLike {
  attachment: string;
}

export interface TerminalCreditAck {
  attachment: string;
  generation: number;
  consumed: number;
}

/** Which attachment and generation an output frame belongs to. */
export interface TerminalCreditToken {
  readonly attachment: string;
  readonly generation: number;
}

export interface TerminalCreditAcker {
  /** The `attached` frame's offer; null for a gateway without credit. Starts generation 0. */
  offer(offer: TerminalCreditOfferLike | null): void;
  /** A `resync` frame: acks of earlier generations no longer count. */
  resync(generation: number): void;
  /** The token for output arriving now; null when there is no credit to ack. */
  token(): TerminalCreditToken | null;
  /** xterm finished writing a frame whose cumulative `end` is this, under this token. */
  written(end: number, token: TerminalCreditToken | null): void;
  dispose(): void;
}

export function createTerminalCreditAcker(options: {
  send(ack: TerminalCreditAck): void;
  requestFrame?: (callback: () => void) => number;
}): TerminalCreditAcker {
  const requestFrame = options.requestFrame ?? ((callback: () => void) => (typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(callback)
    : Number(setTimeout(callback, 16))));
  let current: TerminalCreditToken | null = null;
  let written = 0;
  let sent = 0;
  let scheduled = false;
  let disposed = false;

  const flush = () => {
    scheduled = false;
    if (disposed || !current || written <= sent) return;
    sent = written;
    options.send({ attachment: current.attachment, generation: current.generation, consumed: written });
  };

  const restart = (token: TerminalCreditToken | null) => {
    current = token;
    written = 0;
    sent = 0;
  };

  return {
    offer(offer) {
      restart(offer ? { attachment: offer.attachment, generation: 0 } : null);
    },
    resync(generation) {
      if (current) restart({ attachment: current.attachment, generation });
    },
    token: () => current,
    written(end, token) {
      // Identity, not value: a token from an earlier attachment or generation never counts.
      if (disposed || !current || token !== current || end <= written) return;
      written = end;
      if (!scheduled) {
        scheduled = true;
        requestFrame(flush);
      }
    },
    dispose() {
      disposed = true;
      current = null;
    },
  };
}
