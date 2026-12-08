import { z } from "zod/v4";
import { readBoundedResponse, type NativeAppRequesterOptions } from "./native-app-capabilities";

const WS_TOKEN_TIMEOUT_MS = 10_000;
const MAX_WS_TOKEN_REPLY_BYTES = 8 * 1024;
/** `data:change` frames are tiny; larger kernel frames are skipped without parsing. */
const MAX_FRAME_CHARS = 64 * 1024;
const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const PING_FRAME = JSON.stringify({ type: "ping" });

const WsTokenReplySchema = z.looseObject({ token: z.string().min(1).max(4096) });
const FrameSchema = z.looseObject({ type: z.string().max(128) });

export interface NativeAppDataChangeSocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface NativeAppDataChangeStream {
  /**
   * Holds one gateway kernel `/ws` open while `session` is set, passing each
   * `data:change` frame to `onChange`. A different session reconnects; null closes.
   */
  update(session: string | null, onChange: (change: unknown) => void): void;
}

export interface NativeAppDataChangeStreamOptions extends NativeAppRequesterOptions {
  createWebSocket?: (url: string, headers?: Record<string, string>) => NativeAppDataChangeSocket;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * The main process's own subscription to gateway `data:change` broadcasts, so
 * app views keep receiving `onDataChange` events whichever windows are open.
 */
export function createNativeAppDataChangeStream(options: NativeAppDataChangeStreamOptions): NativeAppDataChangeStream {
  // Electron main runs Node's WebSocket, which accepts headers on the upgrade.
  const createWebSocket = options.createWebSocket ?? ((url, headers) => {
    const NativeSocket = WebSocket as unknown as new (url: string, init?: { headers: Record<string, string> }) => NativeAppDataChangeSocket;
    return new NativeSocket(url, headers ? { headers } : undefined);
  });
  let session: string | null = null;
  let onChange: (change: unknown) => void = () => undefined;
  /** Bumped on every session change; callbacks from an older generation are ignored. */
  let generation = 0;
  let socket: NativeAppDataChangeSocket | null = null;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;

  function clearHeartbeat(): void {
    if (pingTimer) clearInterval(pingTimer);
    if (pongTimer) clearTimeout(pongTimer);
    pingTimer = null;
    pongTimer = null;
  }

  function closeSocket(): void {
    clearHeartbeat();
    const current = socket;
    socket = null;
    if (!current) return;
    current.onopen = null;
    current.onmessage = null;
    current.onerror = null;
    current.onclose = null;
    try { current.close(); }
    catch (error: unknown) { console.warn("[native-app-data] change stream close failed", errorName(error)); }
  }

  function scheduleReconnect(gen: number): void {
    if (gen !== generation || session === null || reconnectTimer) return;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (gen === generation) void connect(gen);
    }, delay);
  }

  async function socketTarget(): Promise<{ url: string; headers?: Record<string, string> }> {
    const token = options.getToken();
    if (!token) throw new Error("Authentication required");
    const origin = new URL(options.getGatewayOrigin());
    if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password) throw new Error("Invalid gateway origin");
    const url = new URL("/ws", origin);
    url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
    // A direct development gateway serves /ws but has no platform token issuer.
    if (origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
      return { url: url.href, headers: { authorization: `Bearer ${token}` } };
    }
    const signal = AbortSignal.timeout(WS_TOKEN_TIMEOUT_MS);
    const response = await (options.fetchFn ?? fetch)(new URL("/api/auth/ws-token", origin).toString(), {
      method: "GET", redirect: "error", signal,
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Change stream token refused");
    }
    const reply = WsTokenReplySchema.safeParse(await readBoundedResponse(response, signal, MAX_WS_TOKEN_REPLY_BYTES));
    if (!reply.success) throw new Error("Change stream token unavailable");
    url.searchParams.set("token", reply.data.token);
    return { url: url.href };
  }

  function handleFrame(gen: number, data: unknown): void {
    if (typeof data !== "string" || data.length > MAX_FRAME_CHARS) return;
    let parsed: unknown;
    try { parsed = JSON.parse(data); }
    catch (error: unknown) {
      console.warn("[native-app-data] change stream sent invalid JSON", errorName(error));
      return;
    }
    const frame = FrameSchema.safeParse(parsed);
    if (!frame.success) return;
    if (frame.data.type === "pong") {
      if (pongTimer) clearTimeout(pongTimer);
      pongTimer = null;
      return;
    }
    if (frame.data.type !== "data:change" || gen !== generation) return;
    onChange({ app: frame.data.app, key: frame.data.key });
  }

  function startHeartbeat(gen: number, current: NativeAppDataChangeSocket): void {
    clearHeartbeat();
    pingTimer = setInterval(() => {
      if (gen !== generation || socket !== current) return;
      try { current.send(PING_FRAME); }
      catch (error: unknown) { console.warn("[native-app-data] change stream ping failed", errorName(error)); }
      if (pongTimer) return;
      pongTimer = setTimeout(() => {
        pongTimer = null;
        if (gen !== generation || socket !== current) return;
        console.warn("[native-app-data] change stream stopped answering; reconnecting");
        closeSocket();
        scheduleReconnect(gen);
      }, PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  }

  async function connect(gen: number): Promise<void> {
    let target: Awaited<ReturnType<typeof socketTarget>>;
    try { target = await socketTarget(); }
    catch (error: unknown) {
      console.warn("[native-app-data] change stream unavailable", errorName(error));
      scheduleReconnect(gen);
      return;
    }
    if (gen !== generation || session === null) return;
    let current: NativeAppDataChangeSocket;
    try { current = createWebSocket(target.url, target.headers); }
    catch (error: unknown) {
      console.warn("[native-app-data] change stream unavailable", errorName(error));
      scheduleReconnect(gen);
      return;
    }
    socket = current;
    current.onopen = () => {
      if (gen !== generation || socket !== current) return;
      attempt = 0;
      startHeartbeat(gen, current);
    };
    current.onmessage = (event) => {
      if (socket === current) handleFrame(gen, event.data);
    };
    // A close always follows an error; reconnecting is handled there.
    current.onerror = () => undefined;
    current.onclose = () => {
      if (socket !== current) return;
      socket = null;
      clearHeartbeat();
      scheduleReconnect(gen);
    };
  }

  return {
    update(nextSession, nextOnChange) {
      onChange = nextOnChange;
      if (nextSession === session) return;
      session = nextSession;
      generation += 1;
      attempt = 0;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      closeSocket();
      if (session !== null) void connect(generation);
    },
  };
}
