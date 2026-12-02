import {
  MAX_NOTIFICATION_FRAME_BYTES, NOTIFICATION_HEARTBEAT_MS, NotificationClientFrameSchema,
  NotificationServerFrameSchema, type NotificationClientFrame, type NotificationView,
} from "@matrix-os/contracts/notifications";

const HANDSHAKE_TIMEOUT_MS = 8_000;
// Leave time to render the banner before the gateway's five-second ack deadline.
const THREAD_LOOKUP_TIMEOUT_MS = 2_500;
const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
// The gateway replaces duplicate sockets for the same installation.
const REPLACED_CLOSE_CODE = 4009;

export interface ViewedNotificationChat {
  chatId: string;
  runActive: boolean;
}

export type NativeNotificationDestination =
  | { type: "chat"; chatId: string }
  | { type: "terminal"; session: string };

interface Options {
  connect(signal: AbortSignal): Promise<WebSocket | null>;
  deviceId: string;
  appVersion: string;
  current(): boolean;
  findTerminal(threadId: string, signal: AbortSignal): Promise<string | null>;
  display(notification: NotificationView, destination: NativeNotificationDestination): boolean;
  resolve(ids: readonly string[]): void;
  badge(count: number): void;
  clear(): void;
}

type Connection = {
  cancellation: AbortController;
  socket?: WebSocket;
  ready: boolean;
  awaitingPong?: boolean;
  handshake?: ReturnType<typeof setTimeout>;
  heartbeat?: ReturnType<typeof setInterval>;
  pendingDisplay?: string;
  threadLookup?: { id: string; abort: () => void };
};

function parseFrame(data: unknown) {
  if (typeof data !== "string" || data.length > MAX_NOTIFICATION_FRAME_BYTES
      || new TextEncoder().encode(data).byteLength > MAX_NOTIFICATION_FRAME_BYTES) return undefined;
  try {
    return NotificationServerFrameSchema.safeParse(JSON.parse(data)).data;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/** One foreground notification connection for a selected owner and computer. */
export class NotificationPresenceSocket {
  private connection: Connection | null = null;
  private active = false;
  private viewing: ViewedNotificationChat | null = null;
  private viewingTerminal: string | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private backoff = MIN_RECONNECT_MS;

  constructor(private readonly options: Options) {}

  setActive(active: boolean): void {
    if (this.active === active) return;
    if (active) {
      this.active = true;
      this.backoff = MIN_RECONNECT_MS;
      void this.open();
      return;
    }
    const connection = this.connection;
    if (connection?.ready) this.sendPresence(connection, false);
    this.active = false;
    this.dispose();
  }

  setViewing(viewing: ViewedNotificationChat | null): void {
    if (this.viewing?.chatId === viewing?.chatId && this.viewing?.runActive === viewing?.runActive) return;
    this.viewing = viewing;
    if (this.connection?.ready) this.sendPresence(this.connection);
  }

  setViewingTerminal(session: string | null): void {
    this.viewingTerminal = session;
  }

  acknowledgeBanner(id: string, outcome: "displayed" | "unavailable"): void {
    const connection = this.connection;
    if (!connection?.ready || connection.pendingDisplay !== id) return;
    connection.pendingDisplay = undefined;
    this.send(connection, { type: "ack", id, outcome });
  }

  clicked(id: string): void {
    if (this.connection?.ready) this.send(this.connection, { type: "clicked", id });
  }

  dispose(): void {
    this.active = false;
    clearTimeout(this.retry);
    this.retry = undefined;
    if (this.connection) this.detach(this.connection);
  }

  private isCurrent(connection: Connection): boolean {
    return this.active && this.connection === connection && this.options.current();
  }

  private async open(): Promise<void> {
    if (!this.active || this.connection || !this.options.current()) return;
    const connection: Connection = { cancellation: new AbortController(), ready: false };
    this.connection = connection;
    connection.handshake = setTimeout(() => this.reconnect(connection), HANDSHAKE_TIMEOUT_MS);
    try {
      const socket = await this.options.connect(connection.cancellation.signal);
      if (!this.isCurrent(connection)) {
        socket?.close();
        return;
      }
      if (!socket) {
        this.reconnect(connection);
        return;
      }
      connection.socket = socket;
      socket.onopen = () => this.send(connection, {
        type: "hello", surface: "mobile", deviceId: this.options.deviceId,
        appVersion: this.options.appVersion, permission: "granted",
      });
      socket.onmessage = ({ data }) => this.receive(connection, data);
      // The gateway's advisory closing frame also precedes ordinary shutdown.
      // Only the replacement close code stops retries in this foreground visit.
      socket.onclose = ({ code }) => code === REPLACED_CLOSE_CODE
        ? this.detach(connection)
        : this.reconnect(connection);
    } catch (error: unknown) {
      if (!this.isCurrent(connection)) return;
      console.warn("[mobile] Notification connection unavailable", error instanceof Error ? error.name : "UnknownError");
      this.reconnect(connection);
    }
  }

  private send(connection: Connection, value: NotificationClientFrame): void {
    const socket = connection.socket;
    if (!this.isCurrent(connection) || socket?.readyState !== WebSocket.OPEN) return;
    const encoded = NotificationClientFrameSchema.safeParse(value);
    if (!encoded.success) return;
    try {
      socket.send(JSON.stringify(encoded.data));
    } catch (error: unknown) {
      console.warn("[mobile] Notification send unavailable", error instanceof Error ? error.name : "UnknownError");
      this.reconnect(connection);
    }
  }

  private sendPresence(connection: Connection, active = true): void {
    const viewing = active ? this.viewing : null;
    this.send(connection, {
      type: "presence", attended: active, visible: active, focused: active, idleMs: 0,
      viewingChatId: viewing?.chatId ?? null, runActiveInView: viewing?.runActive ?? false,
    });
  }

  private receive(connection: Connection, data: unknown): void {
    if (!this.isCurrent(connection)) return;
    const frame = parseFrame(data);
    if (!frame) return;
    if (frame.type === "ready" && !connection.ready) {
      clearTimeout(connection.handshake);
      connection.ready = true;
      this.backoff = MIN_RECONNECT_MS;
      connection.heartbeat = setInterval(() => {
        if (connection.awaitingPong) {
          this.reconnect(connection);
          return;
        }
        connection.awaitingPong = true;
        this.sendPresence(connection);
        this.send(connection, { type: "ping" });
      }, NOTIFICATION_HEARTBEAT_MS);
      this.sendPresence(connection);
    }
    if (!connection.ready) return;
    if (frame.type === "pong") connection.awaitingPong = false;
    if (frame.type === "badge") this.options.badge(frame.count);
    if (frame.type === "resolve") {
      if (connection.pendingDisplay && frame.ids.includes(connection.pendingDisplay)) connection.pendingDisplay = undefined;
      if (connection.threadLookup && frame.ids.includes(connection.threadLookup.id)) this.cancelThreadLookup(connection);
      this.options.resolve(frame.ids);
    }
    if (frame.type !== "show") return;
    const { notification } = frame;
    const { target } = notification;
    if (target.type === "thread") {
      void this.showThread(connection, notification, target.threadId);
    } else if (target.chatId === this.viewing?.chatId) {
      this.send(connection, { type: "ack", id: notification.id, outcome: "inline" });
    } else {
      this.show(connection, notification, target);
    }
  }

  private show(connection: Connection, notification: NotificationView, destination: NativeNotificationDestination | null): void {
    if (destination && this.options.display(notification, destination)) {
      connection.pendingDisplay = notification.id;
    } else {
      this.send(connection, { type: "ack", id: notification.id, outcome: "unavailable" });
    }
  }

  private async showThread(connection: Connection, notification: NotificationView, threadId: string): Promise<void> {
    if (connection.threadLookup) {
      this.show(connection, notification, null);
      return;
    }
    const controller = new AbortController();
    const isCurrent = () => this.isCurrent(connection) && connection.threadLookup === lookup;
    const finish = (session: string | null) => {
      if (!isCurrent()) return;
      this.cancelThreadLookup(connection);
      // Focus can change while the gateway looks up the thread's terminal.
      if (session && session === this.viewingTerminal) {
        this.send(connection, { type: "ack", id: notification.id, outcome: "inline" });
      } else {
        this.show(connection, notification, session ? { type: "terminal", session } : null);
      }
    };
    const timeout = setTimeout(() => finish(null), THREAD_LOOKUP_TIMEOUT_MS);
    const lookup = {
      id: notification.id,
      abort: () => { clearTimeout(timeout); controller.abort(); },
    };
    connection.threadLookup = lookup;
    try {
      finish(await this.options.findTerminal(threadId, controller.signal));
    } catch (error: unknown) {
      if (!isCurrent()) return;
      console.warn("[mobile] Notification terminal unavailable", error instanceof Error ? error.name : "UnknownError");
      finish(null);
    }
  }

  private cancelThreadLookup(connection: Connection): void {
    const lookup = connection.threadLookup;
    connection.threadLookup = undefined;
    lookup?.abort();
  }

  private detach(connection: Connection): void {
    if (this.connection !== connection) return;
    this.connection = null;
    connection.cancellation.abort();
    this.cancelThreadLookup(connection);
    clearTimeout(connection.handshake);
    clearInterval(connection.heartbeat);
    const socket = connection.socket;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      if (socket.readyState < WebSocket.CLOSING) socket.close();
    }
    this.options.clear();
  }

  private reconnect(connection: Connection): void {
    if (!this.isCurrent(connection)) return;
    this.detach(connection);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.open();
    }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, MAX_RECONNECT_MS);
  }
}
