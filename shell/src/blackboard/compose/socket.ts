/**
 * The shell's one `/ws/blackboard` connection (spec 2797 → WebSocket). Browsers
 * cannot set headers on an upgrade, so the URL carries a short-lived query
 * token (`buildAuthenticatedWebSocketUrl`). It reconnects with backoff, follows
 * the views the host has open again after every reconnect, and pings so the
 * gateway's 5 minute idle sweep never drops a quiet board. Listeners and
 * followed views are capped.
 */
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { logFailure } from "./messages";
import { parseFrame, type ServerFrame } from "./frames";

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export type SocketEvent = { kind: "frame"; frame: ServerFrame } | { kind: "open" } | { kind: "closed" };
export type SocketListener = (event: SocketEvent) => void;

export interface BlackboardSocketOptions {
  url(): Promise<string>;
  create(url: string): SocketLike;
  retryMs?: readonly number[];
  pingMs?: number;
}

const OPEN = 1;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
const PING_MS = 60_000;
/** Matches the gateway's per-connection cap. */
const MAX_VIEWS = 20;
const MAX_LISTENERS = 16;

export class BlackboardSocket {
  private socket: SocketLike | null = null;
  private readonly listeners = new Set<SocketListener>();
  private readonly views = new Map<string, number>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private attempt = 0;
  private ready = false;
  private stopped = true;

  constructor(private readonly options: BlackboardSocketOptions) {}

  /** True once the gateway said `ready`, until the connection drops. */
  get open(): boolean {
    return this.ready;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  close(): void {
    this.stopped = true;
    this.clearTimers();
    this.ready = false;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      socket.close();
    }
  }

  /** Returns the unsubscribe. Past the cap the oldest listener is dropped. */
  listen(listener: SocketListener): () => void {
    if (this.listeners.size >= MAX_LISTENERS) {
      const oldest = this.listeners.values().next().value;
      if (oldest) this.listeners.delete(oldest);
      console.warn("[blackboard] socket listener cap reached");
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Follows a view (its `view.patched` and live `source.changed` frames) until the returned release. */
  follow(viewId: string): () => void {
    const count = this.views.get(viewId) ?? 0;
    if (count === 0 && this.views.size >= MAX_VIEWS) {
      console.warn("[blackboard] followed view cap reached");
      return () => undefined;
    }
    this.views.set(viewId, count + 1);
    if (count === 0) this.send({ type: "view.subscribe", viewId });
    return () => {
      const left = (this.views.get(viewId) ?? 1) - 1;
      if (left > 0) {
        this.views.set(viewId, left);
        return;
      }
      this.views.delete(viewId);
      this.send({ type: "view.unsubscribe", viewId });
    };
  }

  /** False when the frame could not be sent now. */
  send(frame: Record<string, unknown>): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch (error) {
      logFailure("socket send", error);
      return false;
    }
  }

  private async connect(): Promise<void> {
    let url: string;
    try {
      url = await this.options.url();
    } catch (error) {
      logFailure("socket credential", error);
      return this.retry();
    }
    if (this.stopped) return;
    let socket: SocketLike;
    try {
      socket = this.options.create(url);
    } catch (error) {
      logFailure("socket open", error);
      return this.retry();
    }
    this.socket = socket;
    socket.onmessage = (event) => this.receive(event.data);
    socket.onerror = () => console.warn("[blackboard] socket error");
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      const wasReady = this.ready;
      this.ready = false;
      this.clearTimers();
      if (wasReady) this.emit({ kind: "closed" });
      this.retry();
    };
  }

  private receive(raw: unknown): void {
    const frame = parseFrame(raw);
    if (!frame) {
      console.warn("[blackboard] dropped a frame the host does not accept");
      return;
    }
    if (frame.type === "ready") {
      this.ready = true;
      this.attempt = 0;
      for (const viewId of this.views.keys()) this.send({ type: "view.subscribe", viewId });
      this.pingTimer = setInterval(() => this.send({ type: "ping" }), this.options.pingMs ?? PING_MS);
      this.emit({ kind: "open" });
      return;
    }
    this.emit({ kind: "frame", frame });
  }

  private emit(event: SocketEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        logFailure("socket listener", error);
      }
    }
  }

  private retry(): void {
    if (this.stopped || this.retryTimer) return;
    const delays = this.options.retryMs ?? RETRY_MS;
    const delay = delays[Math.min(this.attempt, delays.length - 1)] ?? RETRY_MS[0];
    this.attempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.retryTimer = null;
    this.pingTimer = null;
  }
}

/** The shell's socket: query-token auth on the gateway's `/ws/blackboard`. */
export function createBlackboardSocket(): BlackboardSocket {
  return new BlackboardSocket({
    url: () => buildAuthenticatedWebSocketUrl("/ws/blackboard", undefined, { requireToken: true }),
    create: (url) => new WebSocket(url),
  });
}
