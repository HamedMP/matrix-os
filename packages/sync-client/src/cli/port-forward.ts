import { createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { WebSocket as DefaultWebSocket } from "ws";

export interface ForwardSpec {
  localHost: "127.0.0.1";
  localPort: number;
  remoteHost: "127.0.0.1" | "::1" | "localhost";
  remotePort: number;
}

export interface PortForwardEventData {
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  connectionId?: number;
  code?: string;
}

export interface PortForwardHandle extends ForwardSpec {
  ready: Promise<void>;
  closed: Promise<void>;
  close(): Promise<void>;
}

interface ForwardWebSocket {
  readyState: number;
  bufferedAmount?: number;
  binaryType?: string;
  send(data: string | Buffer): void;
  close(): void;
  on(event: "open" | "message" | "close" | "error", listener: (...args: unknown[]) => void): ForwardWebSocket;
  off?(event: "open" | "message" | "close" | "error", listener: (...args: unknown[]) => void): ForwardWebSocket;
}

export interface StartPortForwardOptions extends ForwardSpec {
  gatewayUrl: string;
  token: string;
  /** Resolve the pinned route's current bearer per dial. A failed lookup never falls back. */
  getToken?: (signal: AbortSignal) => Promise<string>;
  maxConnections?: number;
  maxFrameBytes?: number;
  idleTimeoutMs?: number;
  WebSocketImpl?: new (url: string, options?: { headers?: Record<string, string> }) => ForwardWebSocket;
  onEvent?: (type: string, data: PortForwardEventData) => void;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const DEFAULT_MAX_CONNECTIONS = 32;
const DEFAULT_MAX_FRAME_BYTES = 64 * 1024;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const MAX_PENDING_TCP_BYTES = 256 * 1024;
const MAX_PENDING_SOCKET_WRITE_BYTES = 256 * 1024;
const WS_BUFFER_HIGH_WATER_BYTES = 256 * 1024;
const WS_BUFFER_LOW_WATER_BYTES = 128 * 1024;
const WS_BACKPRESSURE_POLL_MS = 10;

function invalidForwardSpec(): Error & { code: string } {
  return Object.assign(new Error("Request failed"), { code: "invalid_forward_spec" });
}

function validatePort(value: string): number {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) {
    throw invalidForwardSpec();
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw invalidForwardSpec();
  }
  return parsed;
}

function parseExplicitSpec(spec: string): { localPort: number; remoteHost: ForwardSpec["remoteHost"]; remotePort: number } {
  const bracketedIpv6 = spec.match(/^(\d+):\[::1\]:(\d+)$/);
  if (bracketedIpv6) {
    return {
      localPort: validatePort(bracketedIpv6[1]!),
      remoteHost: "::1",
      remotePort: validatePort(bracketedIpv6[2]!),
    };
  }

  const parts = spec.split(":");
  if (parts.length !== 3) {
    throw invalidForwardSpec();
  }
  const remoteHost = parts[1]!;
  if (!LOOPBACK_HOSTS.has(remoteHost)) {
    throw invalidForwardSpec();
  }
  return {
    localPort: validatePort(parts[0]!),
    remoteHost: remoteHost as ForwardSpec["remoteHost"],
    remotePort: validatePort(parts[2]!),
  };
}

export function parseForwardSpec(spec: string): ForwardSpec {
  const trimmed = spec.trim();
  if (/^(?:0|[1-9]\d*)$/.test(trimmed)) {
    const port = validatePort(trimmed);
    return {
      localHost: "127.0.0.1",
      localPort: port,
      remoteHost: "127.0.0.1",
      remotePort: port,
    };
  }
  const explicit = parseExplicitSpec(trimmed);
  return {
    localHost: "127.0.0.1",
    ...explicit,
  };
}

export function createForwardWebSocketUrl(gatewayUrl: string): string {
  let end = gatewayUrl.length;
  while (end > 0 && gatewayUrl[end - 1] === "/") end -= 1;
  const url = new URL("/ws/forward", gatewayUrl.slice(0, end));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function bufferFromWsMessage(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.from(String(data));
}

function* splitBuffer(buffer: Buffer, maxBytes: number): Generator<Buffer> {
  for (let offset = 0; offset < buffer.byteLength; offset += maxBytes) {
    yield Buffer.from(buffer.subarray(offset, offset + maxBytes));
  }
}

function createBoundedSocketWriter(
  socket: Socket,
  maxPendingBytes: number,
  onOverflow: () => void,
): { write(chunk: Buffer): void; close(): void } {
  const pending: Buffer[] = [];
  let pendingBytes = 0;
  let waitingDrain = false;
  let closed = false;

  const enqueue = (chunk: Buffer) => {
    if (pendingBytes + chunk.byteLength > maxPendingBytes) {
      onOverflow();
      return;
    }
    pending.push(Buffer.from(chunk));
    pendingBytes += chunk.byteLength;
  };

  const flush = () => {
    if (closed) {
      return;
    }
    waitingDrain = false;
    while (pending.length > 0) {
      const next = pending.shift()!;
      pendingBytes -= next.byteLength;
      if (!socket.write(next)) {
        waitingDrain = true;
        return;
      }
    }
  };

  socket.on("drain", flush);

  return {
    write(chunk: Buffer) {
      if (closed || socket.destroyed) {
        return;
      }
      if (waitingDrain || pending.length > 0) {
        enqueue(chunk);
        return;
      }
      if (!socket.write(chunk)) {
        waitingDrain = true;
      }
    },
    close() {
      closed = true;
      pending.splice(0);
      pendingBytes = 0;
      socket.off("drain", flush);
    },
  };
}

function createWsBackpressureMonitor(
  source: Socket,
  ws: ForwardWebSocket,
): { afterSend(): void; close(): void } {
  let closed = false;
  let paused = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  const bufferedBytes = () => typeof ws.bufferedAmount === "number" ? ws.bufferedAmount : 0;

  const clearPoll = () => {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const schedulePoll = () => {
    if (closed || pollTimer) {
      return;
    }
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (closed) {
        return;
      }
      if (bufferedBytes() <= WS_BUFFER_LOW_WATER_BYTES) {
        if (paused && !source.destroyed) {
          source.resume();
        }
        paused = false;
        return;
      }
      schedulePoll();
    }, WS_BACKPRESSURE_POLL_MS);
    pollTimer.unref?.();
  };

  return {
    afterSend() {
      if (closed || bufferedBytes() <= WS_BUFFER_HIGH_WATER_BYTES) {
        return;
      }
      if (!source.isPaused()) {
        source.pause();
        paused = true;
      }
      schedulePoll();
    },
    close() {
      closed = true;
      clearPoll();
    },
  };
}

type BoundedSocketWriter = ReturnType<typeof createBoundedSocketWriter>;
type WsBackpressureMonitor = ReturnType<typeof createWsBackpressureMonitor>;

export async function startPortForward(options: StartPortForwardOptions): Promise<PortForwardHandle> {
  const maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const WebSocketImpl = options.WebSocketImpl ?? (DefaultWebSocket as unknown as StartPortForwardOptions["WebSocketImpl"]);
  if (!WebSocketImpl) {
    throw Object.assign(new Error("Request failed"), { code: "websocket_unavailable" });
  }
  let resolvedLocalPort = options.localPort;
  const eventData = (connectionId?: number, code?: string): PortForwardEventData => ({
    localHost: options.localHost,
    localPort: resolvedLocalPort,
    remoteHost: options.remoteHost,
    remotePort: options.remotePort,
    connectionId,
    code,
  });

  let nextConnectionId = 1;
  const active = new Set<{
    tcp: Socket;
    ws: ForwardWebSocket;
    socketWriter: BoundedSocketWriter;
    wsBackpressure: WsBackpressureMonitor;
    idleTimer: ReturnType<typeof setTimeout>;
    close(): void;
  }>();
  // Count lookups against the connection limit before any asynchronous work.
  const pending = new Set<Socket>();
  const server = createServer((tcp) => {
    if (active.size + pending.size >= maxConnections) {
      options.onEvent?.("connection_rejected", {
        ...eventData(undefined, "connection_limit"),
      });
      tcp.destroy();
      return;
    }

    const connectionId = nextConnectionId++;
    if (!options.getToken) {
      dial(tcp, connectionId, options.token);
      return;
    }
    pending.add(tcp);
    const controller = new AbortController();
    const cancel = () => {
      if (!pending.delete(tcp)) return;
      clearTimeout(timer);
      controller.abort();
      tcp.destroy();
    };
    const fail = () => {
      if (!pending.has(tcp)) return;
      cancel();
      options.onEvent?.("connection_error", eventData(connectionId, "auth_unavailable"));
    };
    const timer = setTimeout(fail, Math.min(idleTimeoutMs, 10_000));
    timer.unref();
    tcp.once("error", cancel);
    tcp.once("close", cancel);
    const getToken = options.getToken;
    void Promise.resolve().then(() => getToken(controller.signal)).then(token => {
      if (!pending.has(tcp) || tcp.destroyed) return;
      if (!token) return fail();
      dial(tcp, connectionId, token);
      pending.delete(tcp);
      clearTimeout(timer);
      tcp.off("error", cancel);
      tcp.off("close", cancel);
    }).catch(fail);
  });

  function dial(tcp: Socket, connectionId: number, token: string) {
    const ws = new WebSocketImpl!(createForwardWebSocketUrl(options.gatewayUrl), {
      headers: { Authorization: `Bearer ${token}` },
    });
    ws.binaryType = "arraybuffer";
    let remoteReady = false;
    let pendingTcpBytes = 0;
    const pendingTcpChunks: Buffer[] = [];
    let cleanupConnection = () => {};
    const socketWriter = createBoundedSocketWriter(tcp, MAX_PENDING_SOCKET_WRITE_BYTES, () => {
      options.onEvent?.("connection_error", eventData(connectionId, "buffer_overflow"));
      cleanupConnection();
    });
    const wsBackpressure = createWsBackpressureMonitor(tcp, ws);
    const state = {
      tcp,
      ws,
      socketWriter,
      wsBackpressure,
      close: () => cleanupConnection(),
      idleTimer: setTimeout(() => {
        options.onEvent?.("connection_idle_timeout", eventData(connectionId, "idle_timeout"));
        cleanup();
      }, idleTimeoutMs),
    };
    state.idleTimer.unref?.();
    active.add(state);
    options.onEvent?.("connection_open", eventData(connectionId));

    const touch = () => {
      clearTimeout(state.idleTimer);
      state.idleTimer = setTimeout(() => {
        options.onEvent?.("connection_idle_timeout", {
          ...eventData(connectionId, "idle_timeout"),
        });
        cleanup();
      }, idleTimeoutMs);
      state.idleTimer.unref?.();
    };

    const cleanup = () => {
      if (!active.delete(state)) {
        return;
      }
      clearTimeout(state.idleTimer);
      tcp.off("data", onTcpData);
      tcp.off("close", cleanup);
      tcp.off("error", onTcpError);
      state.socketWriter.close();
      state.wsBackpressure.close();
      ws.off?.("open", onWsOpen);
      ws.off?.("message", onWsMessage);
      // A CONNECTING ws emits an asynchronous error when close() aborts its
      // handshake. Keep both listeners until its close event has fired.
      if (!tcp.destroyed) {
        tcp.destroy();
      }
      try {
        if (ws.readyState !== DefaultWebSocket.CLOSED) {
          ws.close();
        }
      } catch (err: unknown) {
        if (err instanceof Error) {
          options.onEvent?.("connection_error", eventData(connectionId, "close_failed"));
        }
      }
      options.onEvent?.("connection_close", eventData(connectionId));
    };
    cleanupConnection = cleanup;

    const sendWsFrame = (chunk: Buffer): boolean => {
      try {
        ws.send(Buffer.from(chunk));
        wsBackpressure.afterSend();
        return true;
      } catch (err: unknown) {
        if (err instanceof Error) {
          options.onEvent?.("connection_error", eventData(connectionId, "send_failed"));
        }
        cleanup();
        return false;
      }
    };

    const onTcpData = (chunk: Buffer) => {
      touch();
      for (const frame of splitBuffer(chunk, maxFrameBytes)) {
        if (!remoteReady) {
          pendingTcpBytes += frame.byteLength;
          if (pendingTcpBytes > MAX_PENDING_TCP_BYTES) {
            options.onEvent?.("connection_error", eventData(connectionId, "buffer_overflow"));
            cleanup();
            return;
          }
          pendingTcpChunks.push(frame);
          continue;
        }
        if (!sendWsFrame(frame)) {
          return;
        }
      }
    };

    const onTcpError = () => {
      options.onEvent?.("connection_error", eventData(connectionId, "tcp_failed"));
      cleanup();
    };

    const onWsOpen = () => {
      touch();
      try {
        ws.send(JSON.stringify({ type: "open", host: options.remoteHost, port: options.remotePort }));
      } catch (err: unknown) {
        if (err instanceof Error) {
          options.onEvent?.("connection_error", eventData(connectionId, "send_failed"));
        }
        cleanup();
      }
    };

    const onWsMessage = (data: unknown, isBinary?: unknown) => {
      touch();
      const binaryFrame =
        isBinary === true ||
        (isBinary === undefined && (Buffer.isBuffer(data) || data instanceof ArrayBuffer || ArrayBuffer.isView(data)));
      if (binaryFrame) {
        const chunk = bufferFromWsMessage(data);
        if (chunk.byteLength > maxFrameBytes) {
          options.onEvent?.("connection_error", eventData(connectionId, "frame_too_large"));
          cleanup();
          return;
        }
        socketWriter.write(chunk);
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(data));
      } catch (err: unknown) {
        if (!(err instanceof SyntaxError)) {
          options.onEvent?.("connection_error", eventData(connectionId, "control_failed"));
        }
        cleanup();
        return;
      }
      if (parsed && typeof parsed === "object" && "type" in parsed) {
        const type = (parsed as { type?: unknown }).type;
        if (type === "ready") {
          remoteReady = true;
          for (const pendingChunk of pendingTcpChunks.splice(0)) {
            if (!sendWsFrame(pendingChunk)) {
              return;
            }
          }
          pendingTcpBytes = 0;
          return;
        }
        if (type === "error") {
          const parsedRecord = parsed as Record<string, unknown>;
          const code = typeof parsedRecord.code === "string"
            ? parsedRecord.code
            : "forward_failed";
          options.onEvent?.("connection_error", eventData(connectionId, code));
        }
      }
      cleanup();
    };

    const onWsError = () => {
      if (!active.has(state)) {
        return;
      }
      options.onEvent?.("connection_error", eventData(connectionId, "websocket_failed"));
      cleanup();
    };

    const onWsClose = () => {
      ws.off?.("close", onWsClose);
      cleanup();
      ws.off?.("error", onWsError);
    };

    tcp.on("data", onTcpData);
    tcp.on("close", cleanup);
    tcp.on("error", onTcpError);
    ws.on("open", onWsOpen);
    ws.on("message", onWsMessage);
    ws.on("close", onWsClose);
    ws.on("error", onWsError);
  }

  const ready = new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.localPort, options.localHost, () => {
      server.off("error", reject);
      const address = server.address() as AddressInfo;
      resolvedLocalPort = address.port;
      options.onEvent?.("ready", eventData());
      resolve();
    });
  });
  const closed = new Promise<void>((resolve) => {
    server.once("close", resolve);
  });

  const closeServer = async () => {
    for (const tcp of pending) tcp.destroy();
    for (const state of Array.from(active)) {
      state.close();
    }
    await new Promise<void>((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((err?: Error) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  };

  await ready;
  return {
    localHost: options.localHost,
    localPort: resolvedLocalPort,
    remoteHost: options.remoteHost,
    remotePort: options.remotePort,
    ready,
    closed,
    close: closeServer,
  };
}
