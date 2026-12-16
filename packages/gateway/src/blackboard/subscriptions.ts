/**
 * Realtime fan-out for `/ws/blackboard` (spec 2797 → WebSocket). One entry per
 * connection, capped, swept by `lastTouched` before the cap applies, drained on
 * shutdown. Each frame is size-checked, parsed, then schema-validated. A failed
 * send drops that subscriber after the broadcast loop.
 */
import { z } from "zod/v4";
import { ViewIdSchema } from "@matrix-os/contracts/blackboard";

const DEFAULT_MAX_SUBSCRIBERS = 100;
const DEFAULT_IDLE_MS = 5 * 60_000;
const MAX_FRAME_BYTES = 32 * 1024;
const MAX_VIEWS_PER_CONNECTION = 20;
const SAFE_ERROR = JSON.stringify({ type: "error", error: "Realtime request failed" });

const InboundFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("view.subscribe"), viewId: ViewIdSchema }),
  z.strictObject({ type: z.literal("view.unsubscribe"), viewId: ViewIdSchema }),
  z.strictObject({ type: z.literal("ping") }),
]);

interface Connection {
  ownerId: string;
  send: (message: string) => void;
  views: Set<string>;
  lastTouched: number;
}

export class BlackboardSubscriptionHub {
  private readonly connections = new Map<string, Connection>();
  private readonly maxSubscribers: number;
  private readonly idleMs: number;
  private readonly now: () => number;
  private closed = false;

  constructor(options: { maxSubscribers?: number; idleMs?: number; now?: () => number } = {}) {
    this.maxSubscribers = options.maxSubscribers ?? DEFAULT_MAX_SUBSCRIBERS;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.connections.size;
  }

  viewsFor(connectionId: string): number {
    return this.connections.get(connectionId)?.views.size ?? 0;
  }

  connect(input: { connectionId: string; ownerId: string; send: (message: string) => void }): void {
    if (this.closed) throw new Error("Realtime hub is closed");
    this.sweep();
    if (!this.connections.has(input.connectionId) && this.connections.size >= this.maxSubscribers) {
      throw new Error("Too many realtime connections");
    }
    this.connections.set(input.connectionId, { ownerId: input.ownerId, send: input.send, views: new Set(), lastTouched: this.now() });
  }

  disconnect(connectionId: string): void {
    this.connections.delete(connectionId);
  }

  /** Handles one inbound frame. Bad frames get a generic error; detail stays in the log. */
  receive(connectionId: string, frame: string): void {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    connection.lastTouched = this.now();
    let parsed: z.infer<typeof InboundFrameSchema>;
    try {
      if (Buffer.byteLength(frame, "utf8") > MAX_FRAME_BYTES) throw new Error("Frame too large");
      parsed = InboundFrameSchema.parse(JSON.parse(frame));
    } catch (error) {
      console.error("[blackboard/realtime] Rejected frame:", error instanceof Error ? error.name : "unknown");
      this.sendTo(connectionId, SAFE_ERROR);
      return;
    }
    if (parsed.type === "view.subscribe") {
      if (connection.views.size >= MAX_VIEWS_PER_CONNECTION && !connection.views.has(parsed.viewId)) {
        this.sendTo(connectionId, SAFE_ERROR);
        return;
      }
      connection.views.add(parsed.viewId);
      this.sendTo(connectionId, JSON.stringify({ type: "view.subscribed", viewId: parsed.viewId }));
    } else if (parsed.type === "view.unsubscribe") {
      connection.views.delete(parsed.viewId);
    } else {
      this.sendTo(connectionId, JSON.stringify({ type: "pong" }));
    }
  }

  broadcastView(ownerId: string, viewId: string, message: unknown): void {
    this.broadcast((connection) => connection.ownerId === ownerId && connection.views.has(viewId), message);
  }

  broadcastOwner(ownerId: string, message: unknown): void {
    this.broadcast((connection) => connection.ownerId === ownerId, message);
  }

  /** Notifies every subscriber, clears the registry and refuses new connections. */
  close(): void {
    this.closed = true;
    const closing = JSON.stringify({ type: "server.closing" });
    for (const [connectionId, connection] of this.connections) {
      try {
        connection.send(closing);
      } catch (error) {
        console.error("[blackboard/realtime] Shutdown notice failed:", connectionId, error instanceof Error ? error.name : "unknown");
      }
    }
    this.connections.clear();
  }

  private broadcast(match: (connection: Connection) => boolean, message: unknown): void {
    const payload = JSON.stringify(message);
    const dead: string[] = [];
    for (const [connectionId, connection] of this.connections) {
      if (!match(connection)) continue;
      try {
        connection.send(payload);
        connection.lastTouched = this.now();
      } catch (error) {
        console.error("[blackboard/realtime] Send failed:", error instanceof Error ? error.name : "unknown");
        dead.push(connectionId);
      }
    }
    for (const connectionId of dead) this.connections.delete(connectionId);
  }

  private sendTo(connectionId: string, message: string): void {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    try {
      connection.send(message);
    } catch (error) {
      console.error("[blackboard/realtime] Send failed:", error instanceof Error ? error.name : "unknown");
      this.connections.delete(connectionId);
    }
  }

  private sweep(): void {
    const now = this.now();
    for (const [connectionId, connection] of this.connections) {
      if (now - connection.lastTouched > this.idleMs) this.connections.delete(connectionId);
    }
  }
}
