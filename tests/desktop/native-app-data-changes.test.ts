import { once } from "node:events";
import { WebSocketServer } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeAppDataChangeStream, type NativeAppDataChangeSocket } from "../../desktop/src/main/embeds/native-app-data-changes";
import { NativeAppBridge } from "../../desktop/src/main/embeds/native-app-bridge";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

class FakeSocket implements NativeAppDataChangeSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];
  closed = false;
  constructor(readonly url: string) {}
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  message(data: unknown) { this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
}

function streamFixture(options: { token?: string | null; tokenStatus?: number } = {}) {
  const sockets: FakeSocket[] = [];
  const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => new Response(
    JSON.stringify({ token: "ws-token-1" }), { status: options.tokenStatus ?? 200, headers: { "content-type": "application/json" } },
  ));
  const token = "token" in options ? options.token : "owner-token";
  const stream = createNativeAppDataChangeStream({
    getGatewayOrigin: () => "https://gateway.test",
    getToken: () => token ?? undefined,
    fetchFn,
    createWebSocket: (url) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
  });
  const changes: unknown[] = [];
  const onChange = (change: unknown) => { changes.push(change); };
  return { stream, sockets, fetchFn, changes, onChange };
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe("main process app data change stream", () => {
  it("opens the gateway kernel socket with a short-lived token and passes on only data changes", async () => {
    const f = streamFixture();
    f.stream.update("session-1", f.onChange);
    await vi.waitFor(() => expect(f.sockets).toHaveLength(1));
    const [url, init] = f.fetchFn.mock.calls[0]!;
    expect(url).toBe("https://gateway.test/api/auth/ws-token");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer owner-token");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(f.sockets[0]!.url).toBe("wss://gateway.test/ws?token=ws-token-1");
    f.sockets[0]!.open();
    f.sockets[0]!.message({ type: "data:change", app: "win-sticky-notes", key: "notes" });
    f.sockets[0]!.message({ type: "os-view:changed" });
    f.sockets[0]!.message("not json");
    f.sockets[0]!.message({ type: "data:change", app: "x", key: "y", padding: "z".repeat(70_000) });
    f.sockets[0]!.message(new ArrayBuffer(4) as unknown as string);
    expect(f.changes).toEqual([{ app: "win-sticky-notes", key: "notes" }]);
  });

  it("subscribes to a direct gateway with the owner header when it has no platform token endpoint", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test gateway port");
    const stream = createNativeAppDataChangeStream({
      getGatewayOrigin: () => `http://127.0.0.1:${address.port}`, getToken: () => "owner",
      fetchFn: async () => new Response(null, { status: 404 }),
    });
    const onChange = vi.fn();
    const upgraded = vi.fn();
    server.on("connection", (peer, request) => {
      upgraded(request.url, request.headers.authorization);
      peer.send(JSON.stringify({ type: "data:change", app: "docs", key: "open-request" }));
    });
    try {
      stream.update("local", onChange);
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith({ app: "docs", key: "open-request" }));
      expect(upgraded).toHaveBeenCalledExactlyOnceWith("/ws", "Bearer owner");
    } finally {
      stream.update(null, onChange);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("stays connected only while app views need it", async () => {
    const f = streamFixture();
    f.stream.update("session-1", f.onChange);
    await vi.waitFor(() => expect(f.sockets).toHaveLength(1));
    f.stream.update("session-1", f.onChange);
    await flush();
    expect(f.sockets).toHaveLength(1);
    f.stream.update(null, f.onChange);
    expect(f.sockets[0]!.closed).toBe(true);
    f.sockets[0]!.message({ type: "data:change", app: "notes", key: "k" });
    expect(f.changes).toEqual([]);
  });

  it("reconnects for a new sign-in and drops the old socket", async () => {
    const f = streamFixture();
    f.stream.update("session-1", f.onChange);
    await vi.waitFor(() => expect(f.sockets).toHaveLength(1));
    f.stream.update("session-2", f.onChange);
    await vi.waitFor(() => expect(f.sockets).toHaveLength(2));
    expect(f.sockets[0]!.closed).toBe(true);
    f.sockets[0]!.message({ type: "data:change", app: "old", key: "k" });
    f.sockets[1]!.message({ type: "data:change", app: "new", key: "k" });
    expect(f.changes).toEqual([{ app: "new", key: "k" }]);
  });

  it("reconnects with backoff after the socket drops or stops answering pings", async () => {
    vi.useFakeTimers();
    const f = streamFixture();
    f.stream.update("session-1", f.onChange);
    await vi.waitFor(() => expect(f.sockets).toHaveLength(1));
    f.sockets[0]!.open();
    f.sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(999);
    expect(f.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(f.sockets).toHaveLength(2));
    f.sockets[1]!.open();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.sockets[1]!.sent).toEqual([JSON.stringify({ type: "ping" })]);
    f.sockets[1]!.message({ type: "pong" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.sockets[1]!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.sockets[1]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(f.sockets).toHaveLength(3));
    f.stream.update(null, f.onChange);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.sockets).toHaveLength(3);
  });

  it("retries without a socket while signed out or the token is refused, logging no details", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const signedOut = streamFixture({ token: null });
    signedOut.stream.update("session-1", signedOut.onChange);
    await vi.advanceTimersByTimeAsync(0);
    expect(signedOut.fetchFn).not.toHaveBeenCalled();
    expect(signedOut.sockets).toHaveLength(0);
    signedOut.stream.update(null, signedOut.onChange);

    const refused = streamFixture({ tokenStatus: 401 });
    refused.stream.update("session-1", refused.onChange);
    await vi.advanceTimersByTimeAsync(0);
    expect(refused.sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refused.fetchFn).toHaveBeenCalledTimes(2);
    refused.stream.update(null, refused.onChange);
    for (const call of warn.mock.calls) expect(JSON.stringify(call)).not.toMatch(/owner-token|ws-token/);
  });
});

describe("app bridge change stream lifetime", () => {
  it("keeps change delivery alive for app windows without the main window, and stops when the last view goes", () => {
    const update = vi.fn();
    const views = new Map<number, { isDestroyed: () => boolean; on: () => void; removeListener: () => void; send: ReturnType<typeof vi.fn> }>();
    for (const id of [7, 8]) views.set(id, { isDestroyed: () => false, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() });
    let generation = 3;
    const bridge = new NativeAppBridge({
      authGeneration: () => generation, generate: vi.fn(), aiRequest: vi.fn(), request: vi.fn(), gatewayRequest: vi.fn(),
      gatewayOrigin: () => "https://gateway.test", getSenderLifecycle: (id) => views.get(id),
      dataChanges: { update },
    });
    bridge.register(7, "win-sticky-notes");
    expect(update).toHaveBeenLastCalledWith("3|https://gateway.test", expect.any(Function));
    const onChange = update.mock.lastCall![1] as (change: unknown) => void;
    onChange({ app: "win-sticky-notes", key: "notes" });
    expect(views.get(7)!.send).toHaveBeenCalledWith("native-app:data-change", { app: "win-sticky-notes", key: "notes" });
    generation = 4;
    bridge.register(8, "oracle");
    expect(update).toHaveBeenLastCalledWith("4|https://gateway.test", expect.any(Function));
    bridge.unregister(7);
    expect(update).toHaveBeenLastCalledWith("4|https://gateway.test", expect.any(Function));
    bridge.unregister(8);
    expect(update).toHaveBeenLastCalledWith(null, expect.any(Function));
  });
});
