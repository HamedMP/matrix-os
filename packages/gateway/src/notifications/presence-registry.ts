import {
  MAX_NOTIFICATION_FRAME_BYTES, NOTIFICATION_PRESENCE_TTL_MS,
  type NotificationClientFrame, type NotificationDevice, type NotificationDevicePermission,
  type NotificationPresenceFrame, type NotificationServerFrame, type NotificationSurface,
} from "@matrix-os/contracts/notifications";

export const MAX_NOTIFICATION_SOCKETS = 64;
const PRESENCE_SWEEP_MS = 30_000;

export interface NotificationPresenceConnection {
  ownerId: string;
  connectionId: symbol;
  deviceId: string;
  surface: NotificationSurface;
  permission: NotificationDevicePermission;
  enabled: boolean;
}

export interface NotificationPresenceRecord extends NotificationPresenceConnection {
  presence: NotificationPresenceFrame;
  receivedAt: number;
  lastActiveAt: number;
}

interface PresenceHandlers {
  onPresence?(record: NotificationPresenceRecord): void;
  onAck?(connection: NotificationPresenceConnection, frame: Extract<NotificationClientFrame, { type: "ack" }>): void;
  onClicked?(connection: NotificationPresenceConnection, frame: Extract<NotificationClientFrame, { type: "clicked" }>): void;
}

interface Socket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

interface Entry {
  socket: Socket;
  openedAt: number;
  deviceId?: string;
  device?: NotificationDevice;
  pendingEnabled?: boolean;
  presence?: NotificationPresenceFrame;
  receivedAt?: number;
}

/** One runtime's owner sockets, including sockets still waiting for hello. */
export class NotificationPresenceRegistry {
  private readonly sockets = new Map<symbol, Entry>(); // Bounded by MAX_NOTIFICATION_SOCKETS and swept by presence TTL.
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private closed = false;
  private handlers: PresenceHandlers = {};

  constructor(
    private readonly ownerId: string,
    private readonly now: () => number,
    private readonly warn: (context: string, error: unknown) => void,
  ) {
    this.sweepTimer = setInterval(() => this.sweep(), PRESENCE_SWEEP_MS);
    this.sweepTimer.unref?.();
  }

  setHandlers(handlers: PresenceHandlers): void {
    if (!this.closed) this.handlers = handlers;
  }

  accept(socket: Socket): symbol | undefined {
    if (this.closed) return undefined;
    this.sweep();
    if (this.sockets.size >= MAX_NOTIFICATION_SOCKETS) {
      const oldest = this.sockets.keys().next().value;
      if (oldest !== undefined) this.disconnect(oldest, 1001, "Connection limit", true);
    }
    const connectionId = Symbol("notification-connection");
    this.sockets.set(connectionId, { socket, openedAt: this.now() });
    return connectionId;
  }

  beginHello(connectionId: symbol, deviceId: string): boolean {
    const entry = this.sockets.get(connectionId);
    if (!entry || entry.deviceId !== undefined) return false;
    entry.deviceId = deviceId;
    return true;
  }

  activate(connectionId: symbol, device: NotificationDevice): boolean {
    const entry = this.sockets.get(connectionId);
    if (!entry || entry.deviceId !== device.deviceId) return false;
    let afterCandidate = false;
    for (const [otherId, other] of this.sockets) {
      if (otherId === connectionId) afterCandidate = true;
      else if (other.device?.deviceId === device.deviceId) {
        if (afterCandidate) {
          this.disconnect(connectionId, 4009, "Connection replaced", true);
          return false;
        }
        this.disconnect(otherId, 4009, "Connection replaced", true);
      }
    }
    entry.device = { ...device, enabled: entry.pendingEnabled ?? device.enabled };
    return this.send(this.ownerId, connectionId, { type: "ready" });
  }

  drop(connectionId: symbol): void {
    this.sockets.delete(connectionId);
  }

  disconnect(connectionId: symbol, code: number, reason: string, announce = false): void {
    const entry = this.sockets.get(connectionId);
    if (!entry) return;
    this.drop(connectionId);
    if (announce) this.trySend(entry, JSON.stringify({ type: "closing" }));
    try {
      entry.socket.close(code, reason);
    } catch (error: unknown) {
      this.warn("Notification socket close failed", error);
    }
  }

  setDeviceEnabled(deviceId: string, enabled: boolean): void {
    for (const entry of this.sockets.values()) {
      if (entry.deviceId !== deviceId) continue;
      entry.pendingEnabled = enabled;
      if (entry.device) entry.device = { ...entry.device, enabled };
    }
  }

  noteDeviceSeen(deviceId: string, lastSeenAt: Date): void {
    const seen = lastSeenAt.toISOString();
    for (const entry of this.sockets.values()) {
      if (entry.device?.deviceId === deviceId && entry.device.lastSeenAt < seen) {
        entry.device = { ...entry.device, lastSeenAt: seen };
      }
    }
  }

  evictDevice(deviceId: string, lastSeenAt: Date): void {
    const lastSeen = lastSeenAt.toISOString();
    for (const [id, entry] of this.sockets) {
      if (entry.device?.deviceId === deviceId && entry.device.lastSeenAt === lastSeen) {
        this.disconnect(id, 1001, "Device expired", true);
      }
    }
  }

  receive(connectionId: symbol, frame: Exclude<NotificationClientFrame, { type: "hello" }>): void {
    const entry = this.sockets.get(connectionId);
    if (!entry?.device) return;
    const connection = this.connection(connectionId, entry.device);
    try {
      switch (frame.type) {
        case "presence":
          entry.presence = frame;
          entry.receivedAt = this.now();
          this.handlers.onPresence?.({ ...connection, presence: frame, receivedAt: entry.receivedAt,
            lastActiveAt: entry.receivedAt - frame.idleMs });
          break;
        case "ack":
          this.handlers.onAck?.(connection, frame);
          break;
        case "clicked":
          this.handlers.onClicked?.(connection, frame);
          break;
        case "ping":
          this.send(this.ownerId, connectionId, { type: "pong" });
          break;
      }
    } catch (error: unknown) {
      this.warn("Notification socket frame handling failed", error);
    }
  }

  list(ownerId: string): NotificationPresenceRecord[] {
    if (ownerId !== this.ownerId) return [];
    const now = this.now();
    const records: NotificationPresenceRecord[] = [];
    for (const [connectionId, { device, presence, receivedAt }] of this.sockets) {
      if (!device || !presence || receivedAt === undefined || now - receivedAt >= NOTIFICATION_PRESENCE_TTL_MS) continue;
      records.push({ ...this.connection(connectionId, device), presence, receivedAt, lastActiveAt: receivedAt - presence.idleMs });
    }
    return records;
  }

  send(ownerId: string, connectionId: symbol, frame: NotificationServerFrame): boolean {
    if (ownerId !== this.ownerId) return false;
    const entry = this.sockets.get(connectionId);
    if (!this.canSend(entry, frame)) return false;
    const text = JSON.stringify(frame);
    if (Buffer.byteLength(text) > MAX_NOTIFICATION_FRAME_BYTES) return false;
    if (this.trySend(entry, text)) return true;
    this.disconnect(connectionId, 1011, "Connection unavailable");
    return false;
  }

  broadcast(ownerId: string, frame: NotificationServerFrame): void {
    if (ownerId !== this.ownerId) return;
    const text = JSON.stringify(frame);
    if (Buffer.byteLength(text) > MAX_NOTIFICATION_FRAME_BYTES) return;
    const failed: symbol[] = [];
    for (const [connectionId, entry] of this.sockets) {
      if (this.canSend(entry, frame) && !this.trySend(entry, text)) failed.push(connectionId);
    }
    for (const connectionId of failed) this.disconnect(connectionId, 1011, "Connection unavailable");
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.sweepTimer);
    this.handlers = {};
    for (const connectionId of this.sockets.keys()) this.disconnect(connectionId, 1001, "Gateway closing", true);
  }

  private connection(connectionId: symbol, device: NotificationDevice): NotificationPresenceConnection {
    return { ownerId: this.ownerId, connectionId, deviceId: device.deviceId, surface: device.surface,
      permission: device.permission, enabled: device.enabled };
  }

  private canSend(entry: Entry | undefined, frame: NotificationServerFrame): entry is Entry {
    return entry?.device !== undefined
      && (entry.device.enabled || (frame.type !== "show" && frame.type !== "test"));
  }

  private trySend(entry: Entry, text: string): boolean {
    try {
      entry.socket.send(text);
      return true;
    } catch (error: unknown) {
      this.warn("Notification socket send failed", error);
      return false;
    }
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.sockets) {
      if (now - (entry.receivedAt ?? entry.openedAt) >= NOTIFICATION_PRESENCE_TTL_MS) {
        this.disconnect(id, 1001, "Presence expired", true);
      }
    }
  }
}
