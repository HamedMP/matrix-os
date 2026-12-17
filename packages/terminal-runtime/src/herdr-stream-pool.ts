// Spreads herdr attachments over a bounded set of core connections (spec 2772
// A2). One herdr-core-client connection carries at most 32 streams; the runtime
// supports more attached terminals than that, so each attachment leases a slot
// on a connection with room and returns it when its stream ends.
import type { HcConnection } from "@matrix-os/herdr-core-client/client";
import { TerminalRuntimeError } from "./errors.js";

/** herdr-core-client's per-connection stream cap (its MAX_STREAMS). */
export const HC_STREAMS_PER_CONNECTION = 32;

export interface HcStreamLease {
  connection: HcConnection;
  /** Frees the slot; safe to call more than once. */
  release(): void;
}

interface Slot {
  connection: HcConnection;
  open: number;
}

export class HcStreamPool {
  private readonly slots: Slot[] = [];
  private dialing: Promise<void> | null = null;
  /** Bumped by close(), so a dial that was in flight is closed rather than kept. */
  private generation = 0;
  private readonly perConnection: number;

  constructor(private readonly options: {
    dial(): Promise<HcConnection>;
    /** Total streams = maxConnections x streamsPerConnection. */
    maxConnections: number;
    streamsPerConnection?: number;
  }) {
    this.perConnection = options.streamsPerConnection ?? HC_STREAMS_PER_CONNECTION;
  }

  /** A slot on a connection with room, dialing another connection when all are full. */
  async lease(): Promise<HcStreamLease> {
    for (;;) {
      const slot = this.slots.find((candidate) => candidate.open < this.perConnection);
      if (slot) return this.take(slot);
      if (!this.dialing && this.slots.length >= this.options.maxConnections) throw new TerminalRuntimeError("capacity");
      this.dialing ??= this.grow().finally(() => { this.dialing = null; });
      await this.dialing;
    }
  }

  private async grow(): Promise<void> {
    const generation = this.generation;
    const connection = await this.options.dial();
    // Closed while dialing: never keep a connection nobody will close.
    if (generation !== this.generation) { connection.close(); return; }
    const slot: Slot = { connection, open: 0 };
    this.slots.push(slot);
    // The client ends every stream on disconnect; their leases release themselves.
    connection.onDisconnect(() => {
      const index = this.slots.indexOf(slot);
      if (index >= 0) this.slots.splice(index, 1);
    });
  }

  private take(slot: Slot): HcStreamLease {
    slot.open += 1;
    let released = false;
    return {
      connection: slot.connection,
      release: () => {
        if (released) return;
        released = true;
        slot.open -= 1;
      },
    };
  }

  close(): void {
    this.generation += 1;
    for (const slot of this.slots.splice(0)) slot.connection.close();
  }
}
