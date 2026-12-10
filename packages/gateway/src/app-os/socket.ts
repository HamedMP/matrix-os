import type { Context, Hono } from "hono";
import type { UpgradeWebSocket, WSContext } from "hono/ws";
import {
  APP_OS_OPERATIONS,
  APP_OS_SOCKET_IDLE_MS,
  APP_OS_SOCKET_PATH,
  APP_OS_STREAMS,
  APP_OS_STREAMS_PER_DOCUMENT,
  AppOsClientFrameSchema,
  AppOsInstallationSchema,
  MAX_APP_OS_CLIENT_FRAME_BYTES,
  appOsFailure,
  isAppOsOperationName,
  type AppOsClientFrame,
  type AppOsSubscribeName,
} from "@matrix-os/contracts/app-os";
import { isPublicSocketStreamName } from "@matrix-os/contracts/public-api";
import { API_TOKEN_CLAIMS_CONTEXT_KEY } from "../public-api/token-auth.js";
import type { PublicTerminalAdmission } from "../public-api/terminal-socket.js";
import { AppIdentitySchema } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import type { AppOsOwnerResolver } from "./owner.js";
import { createAppOsOutbox, type AppOsOutbox, type AppOsPeer } from "./outbox.js";
import { openAppOsStream, type AppOsAuthorize, type AppOsRefusalCode, type AppOsStream } from "./stream.js";
import { openAppOsSource, parseAppOsStreamInput, type AppOsTerminalDeps } from "./terminal-stream.js";

/** Each app document has one socket. Twice the stream limit, so idle documents do not block busy ones. */
export const APP_OS_SOCKETS = 64;
export const APP_OS_SOCKETS_PER_APP = 8;
const IDLE_SWEEP_MS = 5_000;
/** An accepted upgrade that has not finished by then gives its place back. */
const UPGRADE_MS = 10_000;
/** How long a peer has to answer a close before it is terminated. */
const CLOSE_MS = 10_000;
/** How long shutdown waits for a peer to take its `closed` notices. */
const SHUTDOWN_FLUSH_MS = 1_000;

export interface AppOsSocketOptions extends AppOsTerminalDeps {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  authorize: AppOsAuthorize;
  /** Calls back with the app identity whose grants changed. Returns an unsubscribe function. */
  onGrantsChanged(listener: (identity: string) => void): () => void;
  /** The owner rule of the call route, so a caller refused there is refused here. */
  resolveOwner: AppOsOwnerResolver;
  publicTerminal?: PublicTerminalAdmission;
  /** The installed app's one identity, or the name as given when none is installed. */
  resolveIdentity(app: string): Promise<string>;
}

interface RawSocket extends AppOsPeer {
  close(code?: number, reason?: string): void;
  terminate(): void;
}

interface Connection {
  /** As the host named it. Every authorization starts from this. */
  app: string;
  /** The installation whose document this socket serves. Streams are checked against it. */
  installation: string;
  /** Only for counting one app's sockets, with `installation`. Null until the app is looked up. */
  identity: string | null;
  principal: RequestPrincipal;
  raw: RawSocket;
  outbox: AppOsOutbox;
  lastFrameAt: number;
  publicTerminal?: Extract<ReturnType<PublicTerminalAdmission["resolve"]>, { ok: true }>;
  expiry?: ReturnType<typeof setTimeout>;
  /** Open streams by the host's id. */
  streams: Map<string, { stream: AppOsStream; sends: boolean }>;
  /** Streams holding a slot: the open ones, and closed ones still settling. At most 8. */
  slots: Set<AppOsStream>;
}

/** An upgrade. It counts as a socket from before its app is looked up. */
type Admitted = Pick<Connection, "app" | "installation" | "identity" | "principal" | "publicTerminal">;
/** `late` settles with null once the time for the whole upgrade is over. */
interface Place { timer: NodeJS.Timeout; late: Promise<null>; giveUp(): void }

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

/** `GET /ws/app-os?app=<identity>&installation=<hex>`: one socket per app document, carrying all of its streams. */
export function registerAppOsSocket(options: AppOsSocketOptions): { close(): Promise<void> } {
  const connections = new Set<Connection>();
  const upgrading = new Map<Admitted, Place>();
  /** Asked to close, and its transport is still there. Counts like an open one. */
  const leaving = new Map<RawSocket, { socket: Admitted; timer: NodeJS.Timeout }>();
  let streamSlots = 0;
  let sweepTimer: NodeJS.Timeout | null = null;
  let stopped = false;

  /** Forget a connection, whatever state its peer is in. Nothing is sent. */
  function release(connection: Connection): boolean {
    if (!connections.delete(connection)) return false;
    clearTimeout(connection.expiry);
    connection.outbox.close();
    for (const stream of [...connection.slots]) stream.close();
    if (connections.size === 0 && sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    return true;
  }

  /** Its transport has closed or was terminated. */
  function left(raw: RawSocket): void {
    clearTimeout(leaving.get(raw)?.timer);
    leaving.delete(raw);
  }

  function terminate(raw: RawSocket): void {
    left(raw);
    try { raw.terminate(); }
    catch (error: unknown) { console.warn("[app-os] socket terminate failed", error instanceof Error ? error.name : "unknown_error"); }
  }

  function closePeer(raw: RawSocket, socket: Admitted, code: number, reason: string): void {
    const timer = setTimeout(() => { terminate(raw); }, CLOSE_MS);
    timer.unref();
    leaving.set(raw, { socket, timer });
    try { raw.close(code, reason); }
    catch (error: unknown) {
      console.warn("[app-os] socket close failed", error instanceof Error ? error.name : "unknown_error");
      terminate(raw);
    }
  }

  function disconnect(connection: Connection, code: number, reason: string): void {
    if (release(connection)) closePeer(connection.raw, connection, code, reason);
  }

  function evictDead(connection: Connection): void {
    if (release(connection)) terminate(connection.raw);
  }

  function sweepIdle(): void {
    const cutoff = Date.now() - APP_OS_SOCKET_IDLE_MS;
    for (const connection of [...connections]) {
      if (connection.lastFrameAt <= cutoff) disconnect(connection, 1001, "Idle");
    }
  }

  /** Takes a place for an upgrade, unless all are taken by sockets and other upgrades. */
  function reserve(admitted: Admitted): Place | null {
    if (connections.size + upgrading.size + leaving.size >= APP_OS_SOCKETS) return null;
    const { promise: late, resolve } = Promise.withResolvers<null>();
    const timer = setTimeout(() => {
      resolve(null);
      // A lookup that is still running keeps the place, so that hung ones stay bounded.
      if (admitted.identity !== null) upgrading.delete(admitted);
    }, UPGRADE_MS);
    timer.unref();
    const place = { timer, late, giveUp: () => { resolve(null); } };
    upgrading.set(admitted, place);
    return place;
  }

  /** Windows of a replaced app count apart from its successor's. */
  function appIsFull(admitted: Admitted): boolean {
    return [...connections, ...upgrading.keys(), ...[...leaving.values()].map(({ socket }) => socket)].filter(other => other !== admitted
      && other.identity === admitted.identity && other.installation === admitted.installation).length >= APP_OS_SOCKETS_PER_APP;
  }

  /** Gives the place back. False when the upgrade no longer had one. */
  function unreserve(admitted: Admitted): boolean {
    clearTimeout(upgrading.get(admitted)?.timer);
    return upgrading.delete(admitted);
  }

  function connect(admitted: Admitted, ws: WSContext): Connection | null {
    const raw = ws.raw as RawSocket;
    if (!unreserve(admitted) || stopped) {
      closePeer(raw, admitted, stopped ? 1001 : 1013, stopped ? "Closing" : "Busy");
      return null;
    }
    const connection: Connection = {
      ...admitted, raw, lastFrameAt: Date.now(), streams: new Map(), slots: new Set(),
      outbox: createAppOsOutbox({ send: (text, done) => { raw.send(text, done); } }, () => { evictDead(connection); }),
    };
    connections.add(connection);
    const expiresAt = connection.publicTerminal?.expiresAt;
    if (expiresAt !== undefined) {
      connection.expiry = setTimeout(() => disconnect(connection, 1008, "Expired"), Math.max(0, expiresAt - Date.now()));
      connection.expiry.unref();
    }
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
    if (connection.publicTerminal && !isPublicSocketStreamName(operation)) { refuse("denied"); return; }
    const parsed = parseAppOsStreamInput(operation, input);
    if (!parsed.ok) { refuse(parsed.code); return; }
    if (connection.slots.size >= APP_OS_STREAMS_PER_DOCUMENT || streamSlots >= APP_OS_STREAMS) { refuse("busy"); return; }
    // Both slots are taken here, before anything is awaited.
    streamSlots++;
    const publicAttach = connection.publicTerminal?.attach();
    const stream = openAppOsStream({
      app: connection.app, installation: connection.installation, id, operation, input,
      authorize: publicAttach?.authorize ?? options.authorize,
      open: (sink) => openAppOsSource(options, connection.principal, operation, parsed.input, publicAttach ? {
        ...sink, opened() { sink.opened(); publicAttach.finish("ok"); },
      } : sink),
      outbox: connection.outbox,
      onClosed: () => { connection.streams.delete(id); },
      onReleased: () => {
        publicAttach?.finish("error");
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

  const stopRevocations = options.publicTerminal?.onRevoked((ids) => {
    for (const connection of connections) {
      const tokenId = connection.publicTerminal?.tokenId;
      if (tokenId && ids.includes(tokenId)) disconnect(connection, 1008, "Revoked");
    }
  });

  /** Everything the upgrade depends on, its place included, decided before it. */
  async function admit(c: Context): Promise<Admitted | { status: 400 | 401 | 403 | 429 | 500 | 503 }> {
    if (stopped) return { status: 503 };
    const hasApp = c.req.query("app") !== undefined || c.req.query("installation") !== undefined;
    if (!hasApp && options.publicTerminal) {
      const caller = options.publicTerminal.resolve(c);
      if (!caller.ok) return { status: caller.status };
      const identity = caller.tokenId ?? "public-owner";
      const admitted: Admitted = { app: identity, identity, installation: "", principal: caller.principal, publicTerminal: caller };
      if (appIsFull(admitted) || !reserve(admitted)) return { status: 429 };
      return admitted;
    }
    if (c.get(API_TOKEN_CLAIMS_CONTEXT_KEY as never)) return { status: 403 };
    const owner = options.resolveOwner(c);
    if (!owner.ok) return { status: owner.status };
    const apps = c.req.queries("app") ?? [];
    const app = AppIdentitySchema.safeParse(apps[0]);
    const installations = c.req.queries("installation") ?? [];
    const installation = AppOsInstallationSchema.safeParse(installations[0]);
    if (apps.length !== 1 || !app.success || installations.length !== 1 || !installation.success) return { status: 400 };
    const admitted: Admitted = { app: app.data, installation: installation.data, identity: null, principal: owner.principal };
    const place = reserve(admitted);
    if (!place) return { status: 429 };
    const lookup = options.resolveIdentity(app.data).catch((error: unknown) => {
      console.warn("[app-os] socket app unresolved", error instanceof Error ? error.name : "unknown_error");
      return null;
    });
    admitted.identity = await Promise.race([lookup, place.late]);
    if (admitted.identity === null || stopped) {
      void lookup.then(() => { unreserve(admitted); });
      return { status: 503 };
    }
    if (!appIsFull(admitted)) return admitted;
    unreserve(admitted);
    return { status: 429 };
  }

  options.app.get(APP_OS_SOCKET_PATH, async (c, next) => {
    const admitted = await admit(c);
    if ("status" in admitted) return c.json({ error: "Request refused" }, admitted.status);
    const upgrade = options.upgradeWebSocket(() => {
      let connection: Connection | null = null;
      return {
        onOpen(_event, ws) { connection = connect(admitted, ws); },
        onMessage(event) { if (!stopped && connection && connections.has(connection)) receive(connection, event.data); },
        onClose(_event, ws) {
          if (connection) release(connection);
          left(ws.raw as RawSocket);
        },
        onError() { if (connection) evictDead(connection); },
      };
    });
    // Reached only by a request that is not an upgrade.
    return upgrade(c, async () => {
      unreserve(admitted);
      await next();
    });
  });

  /** Streams are detached already. Their notices go out before the socket closes, if the peer takes them in time. */
  function flushAndDisconnect(connection: Connection): Promise<void> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { evictDead(connection); }, SHUTDOWN_FLUSH_MS);
      // Also runs when the connection is released, whoever does it.
      connection.outbox.whenIdle(() => {
        clearTimeout(timer);
        disconnect(connection, 1001, "Closing");
        resolve();
      });
    });
  }

  return {
    async close() {
      if (stopped) return;
      stopped = true;
      stopListening();
      stopRevocations?.();
      for (const [admitted, place] of [...upgrading]) {
        unreserve(admitted);
        // One whose app is still being looked up is answered now.
        place.giveUp();
      }
      for (const connection of [...connections]) {
        for (const { stream } of [...connection.streams.values()]) stream.close("unavailable");
      }
      await Promise.all([...connections].map(flushAndDisconnect));
    },
  };
}
