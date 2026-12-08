import {
  ROUTE_FRAME,
  RouteCloseSchema,
  RouteTicketResponseSchema,
  decodeRouteFrame,
  encodeRouteFrame,
  routeFrameJson,
} from "@matrix-os/contracts";

/**
 * One multiplexed route to a computer (spec 2787 C2): a WebSocket to that
 * computer's `/ws/browser/route`, authenticated with a session ws-token in the
 * URL and a single-use route ticket as the first frame. Each browser
 * connection is a stream. When the socket drops every open stream ends with
 * `route_lost`; nothing ever falls back to a direct connection.
 */

export interface RouteSocket {
  binaryType: string;
  readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface RouteStream {
  readonly id: number;
  write(data: Uint8Array): void;
  end(): void;
  close(): void;
  onData: (data: Uint8Array) => void;
  onEnd: () => void;
  onClose: (code: string) => void;
}

export type RouteState = "idle" | "connecting" | "routed" | "route_lost";

export interface RouteClientDeps {
  /** Platform host of the signed-in account (`auth.getGatewayOrigin()`). */
  getGatewayOrigin: () => string;
  getToken: () => string | null;
  runtimeSlot: string;
  fetchFn?: typeof fetch;
  createSocket?: (url: string) => RouteSocket;
  onState?: (state: RouteState) => void;
}

const REQUEST_TIMEOUT_MS = 10_000;
const OPEN_TIMEOUT_MS = 15_000;
const MAX_STREAMS = 256;

function withRuntime(url: URL, runtimeSlot: string): URL {
  if (runtimeSlot !== "primary") url.searchParams.set("runtime", runtimeSlot);
  return url;
}

export function createRouteClient(deps: RouteClientDeps) {
  const fetchFn = deps.fetchFn ?? ((input, init) => fetch(input, init));
  const createSocket = deps.createSocket ?? ((url: string) => new WebSocket(url) as unknown as RouteSocket);
  let socket: RouteSocket | null = null;
  let ready: Promise<RouteSocket> | null = null;
  let nextStreamId = 1;
  const streams = new Map<number, RouteStream & { opened: (ok: boolean, code?: string) => void }>();
  let state: RouteState = "idle";
  const setState = (next: RouteState) => {
    if (state === next) return;
    state = next;
    deps.onState?.(next);
  };

  async function authedGet(path: string, init: RequestInit = {}): Promise<unknown> {
    const token = deps.getToken();
    if (!token) throw new Error("Authentication required");
    const origin = new URL(deps.getGatewayOrigin());
    if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password) throw new Error("Invalid gateway origin");
    const response = await fetchFn(withRuntime(new URL(path, origin), deps.runtimeSlot).toString(), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(init.headers ?? {}) },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Route request refused (${response.status})`);
    }
    return response.json();
  }

  function dropAll(code: string): void {
    for (const stream of streams.values()) {
      stream.opened(false, code);
      stream.onClose(code);
    }
    streams.clear();
  }

  function handleMessage(data: unknown): void {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data instanceof Uint8Array ? data : null;
    if (!bytes) return;
    const frame = decodeRouteFrame(bytes);
    if (!frame) return;
    const stream = streams.get(frame.streamId);
    switch (frame.type) {
      case ROUTE_FRAME.OPENED:
        stream?.opened(true);
        return;
      case ROUTE_FRAME.DATA:
        stream?.onData(frame.payload.slice());
        return;
      case ROUTE_FRAME.END:
        stream?.onEnd();
        return;
      case ROUTE_FRAME.CLOSE: {
        if (!stream) return;
        streams.delete(frame.streamId);
        const parsed = RouteCloseSchema.safeParse(routeFrameJson(frame));
        const code = parsed.success ? parsed.data.code : "closed";
        stream.opened(false, code);
        stream.onClose(code);
        return;
      }
      default:
        return;
    }
  }

  async function connect(): Promise<RouteSocket> {
    setState("connecting");
    const ticketReply = RouteTicketResponseSchema.parse(await authedGet("/api/browser/route-tickets", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }));
    const wsToken = await authedGet("/api/auth/ws-token") as { token?: unknown };
    if (typeof wsToken.token !== "string" || wsToken.token.length > 4096) throw new Error("Route token unavailable");
    const url = withRuntime(new URL("/ws/browser/route", deps.getGatewayOrigin()), deps.runtimeSlot);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("token", wsToken.token);
    const ws = createSocket(url.toString());
    ws.binaryType = "arraybuffer";
    return new Promise<RouteSocket>((resolve, reject) => {
      let authed = false;
      const timer = setTimeout(() => { if (!authed) { ws.close(); reject(new Error("Route did not open")); } }, OPEN_TIMEOUT_MS);
      ws.onopen = () => ws.send(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, ticketReply.ticket));
      ws.onmessage = (event) => {
        if (!authed) {
          const bytes = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : event.data instanceof Uint8Array ? event.data : null;
          const frame = bytes ? decodeRouteFrame(bytes) : null;
          if (frame?.type === ROUTE_FRAME.AUTH_OK) {
            authed = true;
            clearTimeout(timer);
            setState("routed");
            resolve(ws);
          }
          return;
        }
        handleMessage(event.data);
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (socket === ws) { socket = null; ready = null; }
        if (!authed) reject(new Error("Route closed"));
        dropAll("route_lost");
        setState("route_lost");
      };
      ws.onerror = () => {
        console.warn("[browser-router] Route socket error");
      };
    });
  }

  async function ensure(): Promise<RouteSocket> {
    if (socket && socket.readyState === 1) return socket;
    ready ??= connect().then((ws) => { socket = ws; return ws; }, (error: unknown) => { ready = null; setState("route_lost"); throw error; });
    return ready;
  }

  return {
    state: () => state,
    /** Opens a stream to host:port on the routing computer; resolves once the computer connected it. */
    async open(host: string, port: number): Promise<RouteStream> {
      if (streams.size >= MAX_STREAMS) throw new Error("Too many route streams");
      const ws = await ensure();
      const id = nextStreamId;
      nextStreamId = nextStreamId >= 0xffff_fff0 ? 1 : nextStreamId + 1;
      let settle: (ok: boolean, code?: string) => void = () => {};
      const opened = new Promise<void>((resolve, reject) => {
        settle = (ok, code) => { settle = () => {}; if (ok) resolve(); else reject(new Error(code ?? "closed")); };
      });
      const stream = {
        id,
        write: (data: Uint8Array) => {
          for (let offset = 0; offset < data.byteLength; offset += 60_000) {
            if (ws.readyState !== 1) return;
            ws.send(encodeRouteFrame(ROUTE_FRAME.DATA, id, data.subarray(offset, Math.min(data.byteLength, offset + 60_000))));
          }
        },
        end: () => { if (ws.readyState === 1) ws.send(encodeRouteFrame(ROUTE_FRAME.END, id)); },
        close: () => {
          if (!streams.delete(id)) return;
          if (ws.readyState === 1) ws.send(encodeRouteFrame(ROUTE_FRAME.CLOSE, id, JSON.stringify({ code: "closed" })));
        },
        onData: (_data: Uint8Array) => {},
        onEnd: () => {},
        onClose: (_code: string) => {},
        opened: (ok: boolean, code?: string) => settle(ok, code),
      };
      streams.set(id, stream);
      ws.send(encodeRouteFrame(ROUTE_FRAME.OPEN, id, JSON.stringify({ host, port })));
      await opened;
      return stream;
    },
    close(): void {
      dropAll("route_lost");
      socket?.close(1000, "Router closed");
      socket = null;
      ready = null;
      setState("idle");
    },
  };
}

export type RouteClient = ReturnType<typeof createRouteClient>;
