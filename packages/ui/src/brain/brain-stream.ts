import { BRAIN_EVENT_HEARTBEAT_MS, type BrainEvent } from "@matrix-os/contracts/brain";
import type { BrainClient } from "./brain-client.js";

/** Coyote time: a blip never flashes red. */
export const BRAIN_RECONNECTING_AFTER_MS = 800;
export const BRAIN_OFFLINE_AFTER_MS = 5_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

export type BrainConnection = "connecting" | "live" | "reconnecting" | "offline";

export interface BrainLiveStreamOptions {
  client: Pick<BrainClient, "events">;
  now: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  connection(): BrainConnection;
  /** A new connection state; `aliveAt` is set when the stream just proved it is alive. */
  onConnection(next: BrainConnection, aliveAt?: string): void;
  onEvent(event: BrainEvent): void;
  onResync(): void;
}

/**
 * The ordered Brain event stream with reconnect from the last seen `seq`, exponential backoff and
 * the 800 ms / 5 s reconnecting/offline states. Framework-free; the store owns what events mean.
 */
export class BrainLiveStream {
  private closeStream: (() => void) | null = null;
  private lastSeq: string | undefined;
  private lastAliveAt = 0;
  private streamDownAt: number | null = null;
  private reconnectDelay = RECONNECT_MIN_MS;
  /** Exact coyote deadlines for the current silence: [reconnecting, offline]. */
  private coyoteTimers: unknown[] = [];
  private reconnectTimer: unknown = null;
  private disposed = false;

  constructor(private readonly options: BrainLiveStreamOptions) {}

  connect(): void {
    if (this.disposed) return;
    this.closeStream?.();
    this.lastAliveAt = this.options.now();
    this.closeStream = this.options.client.events.subscribe(this.lastSeq, {
      onEvent: (event) => {
        this.lastSeq = event.seq;
        this.markAlive();
        this.options.onEvent(event);
      },
      onOpen: () => this.markAlive(),
      onHeartbeat: () => this.markAlive(),
      onResyncRequired: () => {
        this.lastSeq = undefined;
        this.options.onResync();
      },
      onError: () => this.down(),
    });
    if (this.coyoteTimers.length === 0) this.scheduleCoyote(BRAIN_EVENT_HEARTBEAT_MS);
  }

  private markAlive(): void {
    this.lastAliveAt = this.options.now();
    this.streamDownAt = null;
    this.reconnectDelay = RECONNECT_MIN_MS;
    // The next frame is due one heartbeat from now; the coyote states count from that due time.
    this.scheduleCoyote(BRAIN_EVENT_HEARTBEAT_MS);
    if (this.options.connection() !== "live") this.options.onConnection("live", new Date(this.lastAliveAt).toISOString());
  }

  /** Re-evaluates the coyote-time connection state. */
  tick(): void {
    if (this.disposed) return;
    const now = this.options.now();
    let silentFor: number;
    if (this.streamDownAt !== null) silentFor = now - this.streamDownAt;
    else silentFor = now - this.lastAliveAt - BRAIN_EVENT_HEARTBEAT_MS;
    const current = this.options.connection();
    const next: BrainConnection = silentFor >= BRAIN_OFFLINE_AFTER_MS ? "offline"
      : silentFor >= BRAIN_RECONNECTING_AFTER_MS ? "reconnecting" : current;
    if (next !== current) this.options.onConnection(next);
  }

  /** Replaces the pending deadlines with reconnecting at `dueIn` + 800 ms and offline at `dueIn` + 5 s. */
  private scheduleCoyote(dueIn: number): void {
    for (const timer of this.coyoteTimers) this.options.clearTimer(timer);
    if (this.disposed) { this.coyoteTimers = []; return; }
    this.coyoteTimers = [
      this.options.setTimer(() => this.tick(), dueIn + BRAIN_RECONNECTING_AFTER_MS),
      this.options.setTimer(() => this.tick(), dueIn + BRAIN_OFFLINE_AFTER_MS),
    ];
  }

  private down(): void {
    if (this.disposed) return;
    this.closeStream = null;
    const firstFailure = this.streamDownAt === null;
    if (firstFailure) {
      // A closed or errored stream starts both deadlines at once.
      this.streamDownAt = this.options.now();
      this.scheduleCoyote(0);
    }
    // A routine stream rotation reconnects at once, inside the 800 ms grace; repeated failures back off.
    const delay = firstFailure ? 0 : this.reconnectDelay;
    if (!firstFailure) this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    if (this.reconnectTimer !== null) this.options.clearTimer(this.reconnectTimer);
    this.reconnectTimer = this.options.setTimer(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of [...this.coyoteTimers, this.reconnectTimer]) if (timer !== null) this.options.clearTimer(timer);
    this.coyoteTimers = [];
    this.reconnectTimer = null;
    this.closeStream?.();
    this.closeStream = null;
  }
}
