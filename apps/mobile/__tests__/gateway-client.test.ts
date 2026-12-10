import {
  GatewayClient,
  DEFAULT_GATEWAY_FETCH_TIMEOUT_MS,
  assertSecureTokenTransport,
} from "../lib/gateway-client";
import { jsonResponse } from "./mobile-shell-test-utils";

describe("GatewayClient", () => {
  // Each test supplies its HTTP responses; Expo 58 does not install fetch in Jest.
  beforeEach(() => { global.fetch = jest.fn(); });

  it("initializes with disconnected state", () => {
    const client = new GatewayClient("http://localhost:4000");
    expect(client.connectionState).toBe("disconnected");
  });

  it("derives HTTP URL correctly", () => {
    const client = new GatewayClient("http://localhost:4000");
    expect(client.httpUrl).toBe("http://localhost:4000");
  });

  it("derives WS URL correctly", () => {
    const client = new GatewayClient("http://localhost:4000");
    expect(client.wsUrl).toBe("ws://localhost:4000/ws");
  });

  it("converts https to wss", () => {
    const client = new GatewayClient("https://my.gateway.com");
    expect(client.wsUrl).toBe("wss://my.gateway.com/ws");
  });

  it("strips trailing slashes from base URL", () => {
    const client = new GatewayClient("http://localhost:4000///");
    expect(client.httpUrl).toBe("http://localhost:4000");
  });

  it("keeps path joins valid for a routed computer URL with a runtime query", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ ok: true }));
    const client = new GatewayClient("https://app.matrix-os.com/vm/pr-919?runtime=pr-919");

    expect(client.httpUrl).toBe("https://app.matrix-os.com/vm/pr-919");

    await client.getTerminalSessions();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/pr-919/api/terminal/workspaces?runtime=pr-919",
      expect.anything(),
    );

    fetchMock.mockRestore();
  });

  it("keeps primary computer URLs without a runtime query untouched", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ ok: true }));
    const client = new GatewayClient("https://app.matrix-os.com/vm/neo");

    expect(client.httpUrl).toBe("https://app.matrix-os.com/vm/neo");

    await client.getTerminalSessions();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/neo/api/terminal/workspaces",
      expect.anything(),
    );

    fetchMock.mockRestore();
  });

  it("routes websockets for hosted computers through the canonical platform origin", () => {
    const routed = new GatewayClient("https://app.matrix-os.com/vm/pr-919?runtime=pr-919");
    expect(routed.wsUrl).toBe("wss://app.matrix-os.com/ws?runtime=pr-919");
    expect(routed.terminalWsUrl).toBe("wss://app.matrix-os.com/ws/terminal/tab?runtime=pr-919");

    const primary = new GatewayClient("https://app.matrix-os.com/vm/neo");
    expect(primary.wsUrl).toBe("wss://app.matrix-os.com/ws");

    const selfHosted = new GatewayClient("https://matrix.example.test");
    expect(selfHosted.wsUrl).toBe("wss://matrix.example.test/ws");
  });

  it("fetches the websocket token from the platform origin for hosted computers", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      jsonResponse({ token: "jwt-token", expiresAt: Date.now() + 60_000 }),
    );
    const client = new GatewayClient("https://app.matrix-os.com/vm/pr-919?runtime=pr-919");

    await client.getWsToken();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/api/auth/ws-token?runtime=pr-919",
      expect.anything(),
    );

    fetchMock.mockRestore();
  });

  it("scopes terminal presence to the selected hosted computer and never falls back to another computer", async () => {
    const fetchMock = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(jsonResponse({ token: "computer-ws-token" }))
      .mockResolvedValueOnce(jsonResponse({}));
    const client = new GatewayClient("https://app.matrix-os.com/vm/laptop?runtime=laptop", "clerk-token");

    await expect(client.getTerminalEventsUrl({ handle: "laptop", slot: "laptop" })).resolves.toBe("wss://app.matrix-os.com/vm/laptop/~runtime/laptop/ws/terminal/events?token=computer-ws-token");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/laptop/~runtime/laptop/api/auth/ws-token",
      expect.objectContaining({ credentials: "omit", headers: expect.objectContaining({ Authorization: "Bearer clerk-token" }) }),
    );
    await expect(client.getTerminalEventsUrl({ handle: "laptop", slot: "laptop" })).resolves.toBeNull();
  });

  it("fails closed if the exact primary is unavailable or the Clerk session is absent", async () => {
    const tokenRoute = "https://app.matrix-os.com/vm/alice/~runtime/primary/api/auth/ws-token";
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (url) => String(url) === tokenRoute
      ? jsonResponse({}, { ok: false, status: 404 })
      : jsonResponse({ token: "other-computer-token" }));
    const client = new GatewayClient("https://app.matrix-os.com/vm/alice", "clerk-token");
    const primary = { handle: "alice", slot: "primary" };

    await expect(client.getTerminalEventsUrl(primary)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(tokenRoute, expect.anything());

    const signedOut = new GatewayClient("https://app.matrix-os.com/vm/alice", async () => null);
    await expect(signedOut.getTerminalEventsUrl(primary)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows only local self-hosted token transport over HTTP and keeps Matrix OS Cloud HTTPS-only", () => {
    expect(() => new GatewayClient("https://app.matrix-os.com", "token")).not.toThrow();
    expect(() => new GatewayClient("http://localhost:4000", "token")).not.toThrow();
    expect(() => new GatewayClient("http://127.0.0.1:4000", "token")).not.toThrow();
    expect(() => new GatewayClient("http://[::1]:4000", "token")).not.toThrow();
    expect(() => new GatewayClient("http://192.168.1.10:4000", "token")).not.toThrow();
    expect(() => new GatewayClient("http://203.0.113.10:4000", "token")).toThrow(
      "Self-hosted gateways with saved credentials require HTTPS/WSS unless they are local.",
    );
    expect(() => new GatewayClient("http://app.matrix-os.com", "token")).toThrow(
      "Matrix OS Cloud requires HTTPS/WSS.",
    );
  });

  it("rejects insecure Matrix OS Cloud URLs for deferred token sources", () => {
    const getToken = jest.fn<Promise<string | null>, []>().mockResolvedValue("token");
    expect(() => new GatewayClient("http://app.matrix-os.com", getToken)).toThrow(
      "Matrix OS Cloud requires HTTPS/WSS.",
    );
  });

  it("rejects websocket query tokens over insecure Matrix OS Cloud URLs", () => {
    const client = new GatewayClient("http://app.matrix-os.com");
    expect(() => client.setWebSocketToken("ws-token")).toThrow(
      "Matrix OS Cloud requires HTTPS/WSS.",
    );
  });

  it("validates standalone gateway token transport URLs", () => {
    expect(() => assertSecureTokenTransport("wss://app.matrix-os.com")).not.toThrow();
    expect(() => assertSecureTokenTransport("ws://app.matrix-os.com")).toThrow(
      "Matrix OS Cloud requires HTTPS/WSS.",
    );
    expect(() => assertSecureTokenTransport("ws://192.168.1.10:4000")).not.toThrow();
    expect(() => assertSecureTokenTransport("ws://203.0.113.10:4000")).toThrow(
      "Self-hosted gateways with saved credentials require HTTPS/WSS unless they are local.",
    );
  });

  it("registers message handlers", () => {
    const client = new GatewayClient("http://localhost:4000");
    const handler = jest.fn();
    const unsub = client.onMessage(handler);
    expect(typeof unsub).toBe("function");
    unsub();
  });

  it("registers state change handlers", () => {
    const client = new GatewayClient("http://localhost:4000");
    const handler = jest.fn();
    const unsub = client.onStateChange(handler);
    expect(typeof unsub).toBe("function");
    unsub();
  });

  it("unsubscribes message handlers", () => {
    const client = new GatewayClient("http://localhost:4000");
    const handler = jest.fn();
    const unsub = client.onMessage(handler);
    unsub();
    // handler should no longer be registered
  });

  it("reports isConnected as false when not connected", () => {
    const client = new GatewayClient("http://localhost:4000");
    expect(client.isConnected).toBe(false);
  });

  it("sendMessage returns false when not connected", () => {
    const client = new GatewayClient("http://localhost:4000");
    expect(client.sendMessage("hello")).toBe(false);
  });

  it("send returns false when not connected", () => {
    const client = new GatewayClient("http://localhost:4000");
    expect(client.send({ type: "message", text: "test" })).toBe(false);
  });

  it("opens native websocket connections with bearer headers", () => {
    const OriginalWebSocket = global.WebSocket;
    const webSocketMock = jest.fn().mockImplementation(() => ({
      readyState: 0,
      close: jest.fn(),
    }));
    global.WebSocket = webSocketMock as unknown as typeof WebSocket;

    const client = new GatewayClient("https://app.matrix-os.com", "clerk-token");
    client.connect();

    expect(webSocketMock).toHaveBeenCalledWith(
      "wss://app.matrix-os.com/ws",
      [],
      { headers: { Authorization: "Bearer clerk-token" } },
    );

    global.WebSocket = OriginalWebSocket;
  });

  it("uses platform websocket tokens in the upgrade URL when present", () => {
    const OriginalWebSocket = global.WebSocket;
    const webSocketMock = jest.fn().mockImplementation(() => ({
      readyState: 0,
      close: jest.fn(),
    }));
    global.WebSocket = webSocketMock as unknown as typeof WebSocket;

    const client = new GatewayClient("https://app.matrix-os.com", "clerk-token", "ws-token");
    client.connect();

    expect(webSocketMock).toHaveBeenCalledWith(
      "wss://app.matrix-os.com/ws?token=ws-token",
      [],
      { headers: { Authorization: "Bearer clerk-token" } },
    );

    global.WebSocket = OriginalWebSocket;
  });

  it("refreshes Clerk bearer tokens for each gateway HTTP request", async () => {
    const getToken = jest
      .fn<Promise<string | null>, []>()
      .mockResolvedValueOnce("token-1")
      .mockResolvedValueOnce("token-2");
    const fetchMock = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(jsonResponse({ workspaces: [] }))
      .mockResolvedValueOnce(jsonResponse([]));

    const client = new GatewayClient("http://localhost:4000", getToken);
    await expect(client.getTerminalSessions()).resolves.toEqual([]);
    await expect(client.getTasks()).resolves.toEqual([]);

    expect(getToken).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "http://localhost:4000/api/terminal/workspaces", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer token-1" }),
    }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, "http://localhost:4000/api/tasks", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer token-2" }),
    }));

    fetchMock.mockRestore();
  });

  it("fetches a platform websocket token using bearer auth", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValueOnce(jsonResponse({ token: "ws-token" }));

    const client = new GatewayClient("https://app.matrix-os.com", "clerk-token");
    await expect(client.getWsToken()).resolves.toBe("ws-token");
    expect(fetchMock).toHaveBeenCalledWith("https://app.matrix-os.com/api/auth/ws-token", expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: "Bearer clerk-token",
        "Content-Type": "application/json",
      }),
      signal: expect.any(Object),
    }));

    fetchMock.mockRestore();
  });

  it("refreshes expired websocket tokens before reconnecting", async () => {
    jest.useFakeTimers();
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const OriginalWebSocket = global.WebSocket;
    const sockets: Array<{
      readyState: number;
      close: jest.Mock;
      onopen: (() => void) | null;
      onmessage: ((event: { data: string }) => void) | null;
      onerror: (() => void) | null;
      onclose: ((event: { code: number; reason: string }) => void) | null;
    }> = [];
    const webSocketMock = jest.fn().mockImplementation(() => {
      const socket = {
        readyState: 0,
        close: jest.fn(),
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
      };
      sockets.push(socket);
      return socket;
    });
    global.WebSocket = {
      OPEN: 1,
      CLOSED: 3,
    } as typeof WebSocket;
    global.WebSocket = webSocketMock as unknown as typeof WebSocket;
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValueOnce({
      ok: true,
      json: jest.fn().mockResolvedValueOnce({
        token: "fresh-ws-token",
        expiresAt: Date.now() + 300_000,
      }),
    } as unknown as Response);

    const client = new GatewayClient("https://app.matrix-os.com", "clerk-token");
    client.setWebSocketToken("expired-ws-token", Date.now() - 1000);
    client.connect();
    sockets[0]?.onclose?.({ code: 1006, reason: "/home/matrix/home token=ghp_privatevalue1234567890" });

    await jest.runOnlyPendingTimersAsync();

    expect(warnSpy).toHaveBeenCalledWith(
      "[mobile] websocket closed",
      expect.objectContaining({
        name: "Unknown",
        message: expect.stringContaining("[path]"),
      }),
    );
    expect(JSON.stringify(warnSpy.mock.calls)).not.toMatch(/\/home\/matrix|ghp_privatevalue/i);

    expect(fetchMock).toHaveBeenCalledWith("https://app.matrix-os.com/api/auth/ws-token", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer clerk-token" }),
    }));
    expect(webSocketMock).toHaveBeenLastCalledWith(
      "wss://app.matrix-os.com/ws?token=fresh-ws-token",
      [],
      { headers: { Authorization: "Bearer clerk-token" } },
    );

    fetchMock.mockRestore();
    warnSpy.mockRestore();
    global.WebSocket = OriginalWebSocket;
    jest.useRealTimers();
  });

  it("adds timeout signals to gateway HTTP requests", async () => {
    const timeoutSpy = jest.spyOn(AbortSignal, "timeout").mockReturnValue("timeout-signal" as unknown as AbortSignal);
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValueOnce(jsonResponse({ workspaces: [] }));

    const client = new GatewayClient("http://localhost:4000");
    await expect(client.getTerminalSessions()).resolves.toEqual([]);

    expect(timeoutSpy).toHaveBeenCalledWith(DEFAULT_GATEWAY_FETCH_TIMEOUT_MS);
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:4000/api/terminal/workspaces", expect.objectContaining({
      signal: "timeout-signal",
    }));

    fetchMock.mockRestore();
    timeoutSpy.mockRestore();
  });

});
