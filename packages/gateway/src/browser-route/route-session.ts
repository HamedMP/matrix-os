import { connect as netConnect, type Socket } from "node:net";
import {
  ROUTE_AUTH_TIMEOUT_MS,
  ROUTE_FRAME,
  ROUTE_FRAME_HEADER_BYTES,
  ROUTE_FRAME_MAX_BYTES,
  ROUTE_NEW_STREAMS_PER_SECOND,
  ROUTE_STREAMS_PER_SESSION,
  RouteOpenSchema,
  decodeRouteFrame,
  encodeRouteFrame,
  routeFrameJson,
  type RouteFrameType,
} from "@matrix-os/contracts";
import type { EgressDecision } from "./egress-policy.js";

const CONNECT_TIMEOUT_MS = 10_000;
const DATA_CHUNK = ROUTE_FRAME_MAX_BYTES - ROUTE_FRAME_HEADER_BYTES;
/** Pause a target socket while this much is queued on the route WebSocket. */
const HIGH_WATER_BYTES = 4 * 1024 * 1024;
/** Bytes queued toward one target (and all of a session's) before the stream is closed as over the limit. */
export const STREAM_QUEUE_LIMIT_BYTES = 2 * 1024 * 1024;
export const SESSION_QUEUE_LIMIT_BYTES = 16 * 1024 * 1024;

export interface RouteSessionTransport {
  send(frame: Uint8Array<ArrayBuffer>): void;
  close(code: number, reason: string): void;
  bufferedAmount?(): number;
}

export interface RouteSessionDeps {
  transport: RouteSessionTransport;
  redeemTicket: (ticket: string) => string | null;
  /** The owner whose session opened the socket; a ticket for anyone else is refused. */
  ownerId: string;
  decide: (host: string, port: number) => Promise<EgressDecision>;
  connect?: (address: string, port: number) => Socket;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => { cancel(): void };
}

type CloseCode = "denied" | "unreachable" | "timeout" | "limit" | "closed" | "route_lost" | "invalid";

/**
 * One routed-browser WebSocket (spec 2787 C2): the first frame must be a valid
 * single-use ticket for this owner within 5 s; then each OPEN asks for a TCP
 * connection that the egress policy allows, at most 256 at once and 50 new per
 * second. Malformed or oversized frames close the socket with a generic error.
 */
export function createRouteSession(deps: RouteSessionDeps) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref?.();
    return { cancel: () => clearTimeout(timer) };
  });
  const connect = deps.connect ?? ((address, port) => netConnect({ host: address, port }));
  const streams = new Map<number, Socket>();
  /** Streams whose OPEN is waiting on the egress decision; a duplicate id or a CLOSE meanwhile is honoured. */
  const pending = new Set<number>();
  const cancelledWhilePending = new Set<number>();
  let authed = false;
  let closed = false;
  let windowStart = now();
  let openedInWindow = 0;

  const send = (type: RouteFrameType, streamId: number, payload?: Uint8Array | string) => {
    if (closed) return;
    try {
      deps.transport.send(encodeRouteFrame(type, streamId, payload));
    } catch (error: unknown) {
      console.warn("[browser-route] Send failed:", error instanceof Error ? error.name : "UnknownError");
      shutdown("route_lost");
    }
  };
  const closeStream = (streamId: number, code: CloseCode) => {
    const socket = streams.get(streamId);
    if (socket) {
      streams.delete(streamId);
      socket.destroy();
    }
    send(ROUTE_FRAME.CLOSE, streamId, JSON.stringify({ code }));
  };

  const queuedBytes = () => {
    let total = 0;
    for (const socket of streams.values()) total += socket.writableLength;
    return total;
  };

  function shutdown(code: CloseCode = "closed"): void {
    if (closed) return;
    for (const [streamId, socket] of streams) {
      socket.destroy();
      try {
        deps.transport.send(encodeRouteFrame(ROUTE_FRAME.CLOSE, streamId, JSON.stringify({ code })));
      } catch (error: unknown) {
        console.warn("[browser-route] Close notice failed:", error instanceof Error ? error.name : "UnknownError");
      }
    }
    streams.clear();
    closed = true;
    authTimer.cancel();
    try {
      deps.transport.close(code === "invalid" ? 1008 : 1000, code === "invalid" ? "Invalid route frame" : "Route closed");
    } catch (error: unknown) {
      console.warn("[browser-route] Close failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }

  const authTimer = setTimer(() => { if (!authed) shutdown("invalid"); }, ROUTE_AUTH_TIMEOUT_MS);

  async function open(streamId: number, payload: unknown): Promise<void> {
    const parsed = RouteOpenSchema.safeParse(payload);
    if (!parsed.success || streams.has(streamId) || pending.has(streamId) || streamId === 0) { closeStream(streamId, "invalid"); return; }
    const time = now();
    if (time - windowStart >= 1_000) { windowStart = time; openedInWindow = 0; }
    if (streams.size + pending.size >= ROUTE_STREAMS_PER_SESSION || openedInWindow >= ROUTE_NEW_STREAMS_PER_SECOND) { closeStream(streamId, "limit"); return; }
    openedInWindow += 1;
    pending.add(streamId);
    let decision: Awaited<ReturnType<typeof deps.decide>>;
    try {
      decision = await deps.decide(parsed.data.host, parsed.data.port);
    } finally {
      pending.delete(streamId);
    }
    if (closed) return;
    // The client closed the stream while we were deciding: open nothing.
    if (cancelledWhilePending.delete(streamId)) return;
    if (!decision.ok) { closeStream(streamId, decision.reason); return; }
    const socket = connect(decision.address, parsed.data.port);
    streams.set(streamId, socket);
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => { if (socket.connecting) closeStream(streamId, "timeout"); });
    socket.once("connect", () => { socket.setTimeout(0); send(ROUTE_FRAME.OPENED, streamId); });
    socket.on("data", (chunk: Buffer) => {
      for (let offset = 0; offset < chunk.byteLength; offset += DATA_CHUNK) {
        send(ROUTE_FRAME.DATA, streamId, chunk.subarray(offset, Math.min(chunk.byteLength, offset + DATA_CHUNK)));
      }
      if ((deps.transport.bufferedAmount?.() ?? 0) > HIGH_WATER_BYTES) {
        socket.pause();
        const resume = () => {
          if ((deps.transport.bufferedAmount?.() ?? 0) <= HIGH_WATER_BYTES || closed) socket.resume();
          else setTimer(resume, 25);
        };
        setTimer(resume, 25);
      }
    });
    socket.on("end", () => send(ROUTE_FRAME.END, streamId));
    socket.on("error", (error: Error) => {
      if (!streams.has(streamId)) return;
      console.warn("[browser-route] Target connection failed:", error.name);
      closeStream(streamId, "unreachable");
    });
    socket.on("close", () => {
      if (!streams.has(streamId)) return;
      streams.delete(streamId);
      send(ROUTE_FRAME.CLOSE, streamId, JSON.stringify({ code: "closed" }));
    });
  }

  function handle(data: Uint8Array): void {
    if (closed) return;
    const frame = decodeRouteFrame(data);
    if (!frame) { shutdown("invalid"); return; }
    if (!authed) {
      if (frame.type !== ROUTE_FRAME.AUTH) { shutdown("invalid"); return; }
      const owner = deps.redeemTicket(new TextDecoder().decode(frame.payload));
      if (owner === null || owner !== deps.ownerId) { shutdown("invalid"); return; }
      authed = true;
      authTimer.cancel();
      send(ROUTE_FRAME.AUTH_OK, 0);
      return;
    }
    switch (frame.type) {
      case ROUTE_FRAME.OPEN:
        void open(frame.streamId, routeFrameJson(frame)).catch((error: unknown) => {
          console.warn("[browser-route] Open failed:", error instanceof Error ? error.name : "UnknownError");
          cancelledWhilePending.delete(frame.streamId);
          closeStream(frame.streamId, "unreachable");
        });
        return;
      case ROUTE_FRAME.DATA: {
        const socket = streams.get(frame.streamId);
        if (!socket || socket.destroyed) return;
        socket.write(frame.payload);
        // A target that stops reading would otherwise make the gateway queue without bound.
        if (socket.writableLength > STREAM_QUEUE_LIMIT_BYTES || queuedBytes() > SESSION_QUEUE_LIMIT_BYTES) closeStream(frame.streamId, "limit");
        return;
      }
      case ROUTE_FRAME.END:
        streams.get(frame.streamId)?.end();
        return;
      case ROUTE_FRAME.CLOSE: {
        if (pending.has(frame.streamId)) cancelledWhilePending.add(frame.streamId);
        const socket = streams.get(frame.streamId);
        streams.delete(frame.streamId);
        socket?.destroy();
        return;
      }
      case ROUTE_FRAME.PING:
        send(ROUTE_FRAME.PONG, 0);
        return;
      default:
        shutdown("invalid");
    }
  }

  return { handle, shutdown, streamCount: () => streams.size, isAuthed: () => authed };
}
