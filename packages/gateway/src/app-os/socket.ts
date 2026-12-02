import type { Context, Hono } from "hono";
import type { UpgradeWebSocket, WSContext } from "hono/ws";
import {
  APP_OS_OPERATIONS,
  APP_OS_SOCKET_IDLE_MS,
  APP_OS_SOCKET_PATH,
  APP_OS_STREAMS,
  APP_OS_STREAMS_PER_DOCUMENT,
  AppOsClientFrameSchema,
  MAX_APP_OS_CLIENT_FRAME_BYTES,
  appOsFailure,
  isAppOsOperationName,
  type AppOsClientFrame,
  type AppOsSubscribeName,
} from "@matrix-os/contracts/app-os";
import { AppIdentitySchema } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { createAppOsOutbox, type AppOsOutbox, type AppOsPeer } from "./outbox.js";
import { openAppOsStream, type AppOsAuthorize, type AppOsRefusalCode, type AppOsStream } from "./stream.js";
import { openAppOsSource, parseAppOsStreamInput, type AppOsTerminalDeps, type AppOsViewer } from "./terminal-stream.js";

/** Each app document has one socket. Twice the stream limit, so idle documents do not block busy ones. */
export const APP_OS_SOCKETS = 64;
export const APP_OS_SOCKETS_PER_APP = 8;
const IDLE_SWEEP_MS = 5_000;

export interface AppOsSocketOptions extends AppOsTerminalDeps {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  authorize: AppOsAuthorize;
  /** Calls back with the app identity whose grants changed. Returns an unsubscribe function. */
  onGrantsChanged(listener: (identity: string) => void): () => void;
  /** Throws when the request has no principal. */
  getPrincipal(context: Context): RequestPrincipal;
  /** Only the interactive computer owner. Delegated principals are refused. */
  isAllowedPrincipal(context: Context, principal: RequestPrincipal): boolean;
  /** Signed preview delegation, as the built-in Terminal uses it. Omit to refuse it. */
  getPreviewTerminalOwner?(context: Context): string | undefined;
}

interface RawSocket extends AppOsPeer {
  close(code?: number, reason?: string): void;
  terminate(): void;
}

interface Connection {
  app: string;
  viewer: AppOsViewer;
  raw: RawSocket;
  outbox: AppOsOutbox;
  lastFrameAt: number;
  /** Open streams by the host's id. */
  streams: Map<string, { stream: AppOsStream; sends: boolean }>;
  /** Streams holding a slot: the open ones, and closed ones still settling. At most 8. */
  slots: Set<AppOsStream>;
}

function isSubscribeOperation(name: string): name is AppOsSubscribeName {
  return isAppOsOperationName(name) && APP_OS_OPERATIONS[name].kind === "subscribe";
}

function parseClientFrame(text: string): AppOsClientFrame | null {
  try { return AppOsClientFrameSchema.safeParse(JSON.parse(text)).data ?? null; }
  catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** `GET /ws/app-os?app=<identity>`: one socket per app document, carrying all of its streams. */
export function registerAppOsSocket(options: AppOsSocketOptions): { close(): void } {
  const connections = new Set<Connection>();
  let streamSlots = 0;
  let sweepTimer: NodeJS.Timeout | null = null;
  let stopped = false;

  /** Forget a connection, whatever state its peer is in. Nothing is sent. */
  function release(connection: Connection): boolean {
    if (!connections.delete(connection)) return false;
    connection.outbox.close();
    for (const stream of [...connection.slots]) stream.close();
    if (connections.size === 0 && sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    return true;
  }

  function closePeer(raw: Pick<RawSocket, "close">, code: number, reason: string): void {
    try { raw.close(code, reason); }
    catch (error: unknown) { console.warn("[app-os] socket close failed", error instanceof Error ? error.name : "unknown_error"); }
  }

  function disconnect(connection: Connection, code: number, reason: string): void {
    if (release(connection)) closePeer(connection.raw, code, reason);
  }

  function evictDead(connection: Connection): void {
    if (!release(connection)) return;
    try { connection.raw.terminate(); }
    catch (error: unknown) { console.warn("[app-os] socket terminate failed", error instanceof Error ? error.name : "unknown_error"); }
  }

  function sweepIdle(): void {
    const cutoff = Date.now() - APP_OS_SOCKET_IDLE_MS;
    for (const connection of [...connections]) {
      if (connection.lastFrameAt <= cutoff) disconnect(connection, 1001, "Idle");
    }
  }

  function connect(app: string, viewer: AppOsViewer, ws: WSContext): Connection | null {
    const raw = ws.raw as RawSocket;
    const sameApp = [...connections].filter((connection) => connection.app === app).length;
    if (stopped || connections.size >= APP_OS_SOCKETS || sameApp >= APP_OS_SOCKETS_PER_APP) {
      closePeer(raw, stopped ? 1001 : 1013, stopped ? "Closing" : "Busy");
      return null;
    }
    const connection: Connection = {
      app, viewer, raw, lastFrameAt: Date.now(), streams: new Map(), slots: new Set(),
      outbox: createAppOsOutbox({ send: (text, done) => { raw.send(text, done); } }, () => { evictDead(connection); }),
    };
    connections.add(connection);
    if (!sweepTimer) {
      sweepTimer = setInterval(sweepIdle, IDLE_SWEEP_MS);
      sweepTimer.unref();
    }
    connection.outbox.reply({ type: "ready" });
    return connection;
  }

  function openStream(connection: Connection, frame: Extract<AppOsClientFrame, { type: "open" }>): void {
    const { id, operation, input } = frame;
    const refuse = (code: AppOsRefusalCode) => { connection.outbox.reply({ type: "error", id, error: appOsFailure(code).error }); };
    if (!isSubscribeOperation(operation)) { refuse("invalid_request"); return; }
    const parsed = parseAppOsStreamInput(operation, input);
    if (!parsed.ok) { refuse(parsed.code); return; }
    if (connection.slots.size >= APP_OS_STREAMS_PER_DOCUMENT || streamSlots >= APP_OS_STREAMS) { refuse("busy"); return; }
    // Both slots are taken here, before anything is awaited.
    streamSlots++;
    const stream = openAppOsStream({
      app: connection.app, id, operation, input,
      authorize: options.authorize,
      open: (sink) => openAppOsSource(options, connection.viewer, operation, parsed.input, sink),
      outbox: connection.outbox,
      onClosed: () => { connection.streams.delete(id); },
      onReleased: () => {
        connection.slots.delete(stream);
        streamSlots--;
      },
    });
    connection.slots.add(stream);
    connection.streams.set(id, { stream, sends: "send" in APP_OS_OPERATIONS[operation] });
  }

  function receive(connection: Connection, data: unknown): void {
    const bytes = typeof data === "string" ? Buffer.byteLength(data) : 0;
    if (bytes > MAX_APP_OS_CLIENT_FRAME_BYTES) { disconnect(connection, 1009, "Too much data"); return; }
    const frame = typeof data === "string" ? parseClientFrame(data) : null;
    if (!frame || (frame.type === "open" && connection.streams.has(frame.id))) {
      disconnect(connection, 1003, "Invalid message");
      return;
    }
    connection.lastFrameAt = Date.now();
    if (frame.type === "ping") { connection.outbox.reply({ type: "pong" }); return; }
    if (frame.type === "open") { openStream(connection, frame); return; }
    // The stream may have closed while this frame was on its way.
    const target = connection.streams.get(frame.id);
    if (!target) return;
    if (frame.type === "close") target.stream.close("closed");
    else if (target.sends) target.stream.receive(frame.frame, bytes);
  }

  const stopListening = options.onGrantsChanged((identity) => {
    for (const connection of connections) {
      for (const { stream } of [...connection.streams.values()]) stream.grantsChanged(identity);
    }
  });

  /** Everything the upgrade depends on, decided before it. */
  function admit(c: Context): { app: string; viewer: AppOsViewer } | { status: 400 | 401 | 403 | 503 } {
    if (stopped) return { status: 503 };
    let principal: RequestPrincipal;
    try { principal = options.getPrincipal(c); }
    catch (error: unknown) {
      console.warn("[app-os] socket principal unavailable", error instanceof Error ? error.name : "unknown_error");
      return { status: 401 };
    }
    if (!options.isAllowedPrincipal(c, principal)) return { status: 403 };
    const apps = c.req.queries("app") ?? [];
    const app = AppIdentitySchema.safeParse(apps[0]);
    if (apps.length !== 1 || !app.success) return { status: 400 };
    const previewOwnerId = options.getPreviewTerminalOwner?.(c);
    return { app: app.data, viewer: { principal, ...(previewOwnerId ? { previewOwnerId } : {}) } };
  }

  options.app.get(APP_OS_SOCKET_PATH, async (c, next) => {
    const admitted = admit(c);
    if ("status" in admitted) return c.json({ error: "Request refused" }, admitted.status);
    const upgrade = options.upgradeWebSocket(() => {
      let connection: Connection | null = null;
      return {
        onOpen(_event, ws) { connection = connect(admitted.app, admitted.viewer, ws); },
        onMessage(event) { if (connection && connections.has(connection)) receive(connection, event.data); },
        onClose() { if (connection) release(connection); },
        onError() { if (connection) evictDead(connection); },
      };
    });
    return upgrade(c, next);
  });

  return {
    close() {
      if (stopped) return;
      stopped = true;
      stopListening();
      for (const connection of [...connections]) {
        for (const { stream } of [...connection.streams.values()]) stream.close("unavailable");
        disconnect(connection, 1001, "Closing");
      }
    },
  };
}
