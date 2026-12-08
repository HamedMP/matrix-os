import { SLACK_EPHEMERAL_CONTEXT_MAX_BYTES } from "@matrix-os/contracts";

/**
 * swarm-stub: ChatEphemeralContextPort from WS-5 (spec 2783 D3, `gateway/src/chat/chat-seams.ts`).
 * Run-scoped context that the canonical Chat gives the model in memory only and
 * never writes to a table, log or Brain source. The integrator replaces this
 * local interface with the WS-5 export when it lands.
 */
export interface ChatEphemeralContextPort {
  /** The Chat reads a source's context for one admitted request; returns an unregister function. */
  registerSource(source: "slack", read: (clientRequestId: string) => string | null): () => void;
}

export const SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES = 256;
export const SLACK_EPHEMERAL_CONTEXT_TTL_MS = 30 * 60_000;

interface Entry { context: string; expiresAt: number }

/**
 * R-S8: fetched Slack thread context lives only in this bounded in-memory map
 * (256 runs x 16 KiB, 30 min TTL, cleared on close). Without the WS-5 port the
 * context has no path to the model, so nothing is staged and callers store the
 * fixed "context unavailable" note instead.
 */
export class SlackEphemeralContext {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => Date;
  private unregister: (() => void) | null = null;

  constructor(options: { port?: ChatEphemeralContextPort; now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
    if (options.port) this.unregister = options.port.registerSource("slack", (clientRequestId) => this.read(clientRequestId));
  }

  get available(): boolean { return this.unregister !== null; }

  /** Hold one request's context for the run. Returns false when it cannot reach the model. */
  stage(clientRequestId: string, context: string): boolean {
    if (!this.unregister) return false;
    this.sweep();
    this.entries.delete(clientRequestId);
    while (this.entries.size >= SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(clientRequestId, {
      context: truncateUtf8(context, SLACK_EPHEMERAL_CONTEXT_MAX_BYTES),
      expiresAt: this.now().getTime() + SLACK_EPHEMERAL_CONTEXT_TTL_MS,
    });
    return true;
  }

  read(clientRequestId: string): string | null {
    const entry = this.entries.get(clientRequestId);
    if (!entry) return null;
    if (entry.expiresAt <= this.now().getTime()) { this.entries.delete(clientRequestId); return null; }
    return entry.context;
  }

  release(clientRequestId: string): void { this.entries.delete(clientRequestId); }

  get size(): number { return this.entries.size; }

  close(): void {
    this.entries.clear();
    this.unregister?.();
    this.unregister = null;
  }

  private sweep() {
    const at = this.now().getTime();
    for (const [key, entry] of this.entries) if (entry.expiresAt <= at) this.entries.delete(key);
  }
}

/** Cut to a UTF-8 byte budget without splitting a code point. */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end);
}
