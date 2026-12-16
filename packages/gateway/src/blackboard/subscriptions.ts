/**
 * Realtime fan-out for `/ws/blackboard` (spec 2797 → WebSocket). One entry per
 * connection, capped, swept by `lastTouched` before the cap applies, drained on
 * shutdown. Each frame is size-checked, parsed, then schema-validated. A failed
 * send drops that subscriber after the broadcast loop. `onView` hears when a
 * connection starts or stops following a view (unsubscribe, disconnect, idle
 * sweep or a dead send), which is how live sources start and stop.
 * `onTrustAnswer` hears the owner's answers to trust prompts; the hub only
 * validates them, the broker decides.
 */
import { z } from "zod/v4";
import { ViewIdSchema } from "@matrix-os/contracts/blackboard";
import type { RequestPrincipal } from "../request-principal.js";
import { TrustAnswerSchema, TrustIdSchema, type TrustAnswer } from "./trust.js";

export interface ViewFollowEvent {
  type: "followed" | "released";
  ownerId: string;
  viewId: string;
  principal?: RequestPrincipal;
}

const DEFAULT_MAX_SUBSCRIBERS = 100;
const DEFAULT_IDLE_MS = 5 * 60_000;
const MAX_FRAME_BYTES = 32 * 1024;
const MAX_VIEWS_PER_CONNECTION = 20;
const SAFE_ERROR = JSON.stringify({ type: "error", error: "Realtime request failed" });

const InboundFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("view.subscribe"), viewId: ViewIdSchema }),
  z.strictObject({ type: z.literal("view.unsubscribe"), viewId: ViewIdSchema }),
  z.strictObject({ type: z.literal("ping") }),
  z.strictObject({ type: z.literal("trust.answer"), id: TrustIdSchema, answer: TrustAnswerSchema }),
]);

/** The owner answered a trust prompt on their own socket (`trust.ts`). */
export type TrustAnswerListener = (event: { ownerId: string; id: string; answer: TrustAnswer }) => void;

interface Connection {
  ownerId: string;
  principal?: RequestPrincipal;
  send: (message: string) => void;
  views: Set<string>;
  lastTouched: number;
}

export class BlackboardSubscriptionHub {
  private readonly connections = new Map<string, Connection>();
  private readonly maxSubscribers: number;
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly onView?: (event: ViewFollowEvent) => void;
  private onTrustAnswer: TrustAnswerListener | null = null;
  private closed = false;

  constructor(options: { maxSubscribers?: number; idleMs?: number; now?: () => number; onView?: (event: ViewFollowEvent) => void } = {}) {
    this.onView = options.onView;
    this.maxSubscribers = options.maxSubscribers ?? DEFAULT_MAX_SUBSCRIBERS;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.connections.size;
  }

  /** Set once at startup, after the broker exists. */
  listenTrustAnswers(listener: TrustAnswerListener): void {
    this.onTrustAnswer = listener;
  }

  viewsFor(connectionId: string): number {
    return this.connections.get(connectionId)?.views.size ?? 0;
  }

  connect(input: { connectionId: string; ownerId: string; principal?: RequestPrincipal; send: (message: string) => void }): void {
    if (this.closed) throw new Error("Realtime hub is closed");
    this.sweep();
    if (!this.connections.has(input.connectionId) && this.connections.size >= this.maxSubscribers) {
      throw new Error("Too many realtime connections");
    }
    this.drop(input.connectionId);
    this.connections.set(input.connectionId, {
      ownerId: input.ownerId, send: input.send, views: new Set(), lastTouched: this.now(),
      ...(input.principal ? { principal: input.principal } : {}),
    });
  }

  disconnect(connectionId: string): void {
    this.drop(connectionId);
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
      const added = !connection.views.has(parsed.viewId);
      connection.views.add(parsed.viewId);
      this.sendTo(connectionId, JSON.stringify({ type: "view.subscribed", viewId: parsed.viewId }));
      if (added) this.notify({ type: "followed", ownerId: connection.ownerId, viewId: parsed.viewId, ...(connection.principal ? { principal: connection.principal } : {}) });
    } else if (parsed.type === "view.unsubscribe") {
      if (connection.views.delete(parsed.viewId)) this.notify({ type: "released", ownerId: connection.ownerId, viewId: parsed.viewId });
    } else if (parsed.type === "trust.answer") {
      try {
        this.onTrustAnswer?.({ ownerId: connection.ownerId, id: parsed.id, answer: parsed.answer });
      } catch (error) {
        console.error("[blackboard/realtime] Trust listener failed:", error instanceof Error ? error.name : "unknown");
      }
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
    for (const connectionId of dead) this.drop(connectionId);
  }

  private sendTo(connectionId: string, message: string): void {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    try {
      connection.send(message);
    } catch (error) {
      console.error("[blackboard/realtime] Send failed:", error instanceof Error ? error.name : "unknown");
      this.drop(connectionId);
    }
  }

  /** Removes a connection and releases every view it followed. */
  private drop(connectionId: string): void {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    this.connections.delete(connectionId);
    for (const viewId of connection.views) this.notify({ type: "released", ownerId: connection.ownerId, viewId });
  }

  private notify(event: ViewFollowEvent): void {
    if (!this.onView) return;
    try {
      this.onView(event);
    } catch (error) {
      console.error("[blackboard/realtime] View listener failed:", error instanceof Error ? error.name : "unknown");
    }
  }

  private sweep(): void {
    const now = this.now();
    for (const [connectionId, connection] of this.connections) {
      if (now - connection.lastTouched > this.idleMs) this.drop(connectionId);
    }
  }
}
