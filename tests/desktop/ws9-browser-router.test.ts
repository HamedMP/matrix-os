import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from "node:http";
import { connect as netConnect, createServer as createNetServer, type Server as NetServer } from "node:net";
import { createRouteClient, type RouteSocket } from "../../desktop/src/main/browser-router/route-client";
import { startRouteProxy, type RouteProxy } from "../../desktop/src/main/browser-router/proxy-server";
import { createRouteSession } from "../../packages/gateway/src/browser-route/route-session";
import { createRouteTickets } from "../../packages/gateway/src/browser-route/tickets";
import { createEgressPolicy } from "../../packages/gateway/src/browser-route/egress-policy";

/** A RouteSocket wired straight into a real gateway route session. */
function bridge(tickets: ReturnType<typeof createRouteTickets>, live: { sessions: Array<ReturnType<typeof createRouteSession>> }) {
  return (url: string): RouteSocket => {
    expect(url).toMatch(/\/ws\/browser\/route\?/);
    expect(url).not.toContain("ticket");
    const socket: RouteSocket = {
      binaryType: "arraybuffer", readyState: 0,
      send: (data) => session.handle(data),
      close: () => { socket.readyState = 3; socket.onclose?.(); },
      onopen: null, onmessage: null, onclose: null, onerror: null,
    };
    const session = createRouteSession({
      ownerId: "owner-1",
      redeemTicket: (ticket) => tickets.redeem(ticket),
      decide: createEgressPolicy({ selfPorts: [] }),
      transport: {
        send: (frame) => queueMicrotask(() => socket.onmessage?.({ data: frame.slice().buffer })),
        close: () => { if (socket.readyState !== 3) { socket.readyState = 3; socket.onclose?.(); } },
      },
    });
    live.sessions.push(session);
    queueMicrotask(() => { socket.readyState = 1; socket.onopen?.(); });
    return socket;
  };
}

describe("WS-9 C2 routed partition: local proxy → route → computer", () => {
  let site: HttpServer;
  let echo: NetServer;
  let sitePort: number;
  let echoPort: number;
  let proxy: RouteProxy;
  const live = { sessions: [] as Array<ReturnType<typeof createRouteSession>> };

  beforeEach(async () => {
    live.sessions = [];
    site = createHttpServer((req, res) => {
      res.setHeader("content-type", "text/plain");
      if (req.method !== "POST") { res.end(`routed:${req.url}`); return; }
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => res.end(`posted:${body}`));
    });
    echo = createNetServer((socket) => socket.on("data", (data) => socket.write(Buffer.concat([Buffer.from("echo:"), data]))));
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => echo.listen(0, "127.0.0.1", resolve));
    sitePort = (site.address() as { port: number }).port;
    echoPort = (echo.address() as { port: number }).port;
    const tickets = createRouteTickets();
    const client = createRouteClient({
      getGatewayOrigin: () => "https://app.example.test",
      getToken: () => "session-token",
      runtimeSlot: "build",
      fetchFn: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        expect(url.searchParams.get("runtime")).toBe("build");
        if (url.pathname === "/api/browser/route-tickets") {
          const minted = tickets.mint("owner-1");
          return new Response(JSON.stringify({ ticket: minted.ticket, expiresAt: new Date(minted.expiresAt).toISOString() }));
        }
        return new Response(JSON.stringify({ token: "ws-token" }));
      }) as typeof fetch,
      createSocket: bridge(tickets, live),
    });
    proxy = await startRouteProxy((host, port) => client.open(host, port));
  });

  afterEach(async () => {
    await proxy.close();
    await new Promise<void>((resolve) => site.close(() => resolve()));
    await new Promise<void>((resolve) => echo.close(() => resolve()));
  });

  const auth = () => `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}`;

  function get(path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: proxy.port, path, headers }, (res) => {
        let body = "";
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  it("loads a page on the computer's localhost through the route", async () => {
    const result = await get(`http://127.0.0.1:${sitePort}/recipes`, { "proxy-authorization": auth(), host: `127.0.0.1:${sitePort}` });
    expect(result).toEqual({ status: 200, body: "routed:/recipes" });
  });

  it("tunnels CONNECT streams (HTTPS) byte for byte", async () => {
    const socket = netConnect(proxy.port, "127.0.0.1");
    const received: string[] = [];
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    socket.write(`CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\nHost: 127.0.0.1:${echoPort}\r\nProxy-Authorization: ${auth()}\r\n\r\n`);
    await new Promise<void>((resolve) => socket.on("data", (data) => {
      received.push(data.toString());
      if (received.join("").includes("200 Connection Established")) resolve();
    }));
    socket.write("ping");
    await new Promise<void>((resolve) => socket.on("data", () => { if (received.join("").includes("echo:ping")) resolve(); }));
    expect(received.join("")).toContain("echo:ping");
    socket.destroy();
  });

  it("forwards a chunked upload intact (the body is framed again)", async () => {
    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({
        host: "127.0.0.1", port: proxy.port, method: "POST", path: `http://127.0.0.1:${sitePort}/upload`,
        headers: { "proxy-authorization": auth(), host: `127.0.0.1:${sitePort}`, "transfer-encoding": "chunked" },
      }, (res) => {
        let body = "";
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.write("first-part;");
      req.write("second-part");
      req.end();
    });
    expect(result).toEqual({ status: 200, body: "posted:first-part;second-part" });
  });

  it("refuses another local process without the partition's credential", async () => {
    const result = await get(`http://127.0.0.1:${sitePort}/`, { host: `127.0.0.1:${sitePort}` });
    expect(result.status).toBe(407);
    const wrong = await get(`http://127.0.0.1:${sitePort}/`, { "proxy-authorization": `Basic ${Buffer.from("matrix:guess").toString("base64")}` });
    expect(wrong.status).toBe(407);
  });

  it("fails closed when the route drops: no direct load", async () => {
    await get(`http://127.0.0.1:${sitePort}/warm`, { "proxy-authorization": auth() });
    for (const session of live.sessions) session.shutdown("route_lost");
    let siteHits = 0;
    site.on("request", () => { siteHits += 1; });
    // The next request reconnects through a fresh route (new ticket) or fails; it never bypasses the route.
    const result = await get(`http://169.254.169.254/latest/meta-data`, { "proxy-authorization": auth() });
    expect(result.status).toBe(502);
    expect(siteHits).toBe(0);
  });
});
