import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ROUTE_FRAME, ROUTE_FRAME_MAX_BYTES, decodeRouteFrame, encodeRouteFrame, routeFrameJson, type RouteFrame } from "@matrix-os/contracts";
import { createEgressPolicy, reservedSelfPorts } from "../../packages/gateway/src/browser-route/egress-policy.js";
import { createRouteSession } from "../../packages/gateway/src/browser-route/route-session.js";
import { createRouteTickets } from "../../packages/gateway/src/browser-route/tickets.js";

describe("WS-9 C2 egress policy", () => {
  const decide = createEgressPolicy({ selfPorts: [4000], resolve: async () => [{ address: "93.184.216.34", family: 4 }] });

  it("denies cloud metadata, IPv6 metadata, SMTP and the gateway's own port", async () => {
    expect(await decide("169.254.169.254", 80)).toEqual({ ok: false, reason: "denied" });
    expect(await decide("[fd00:ec2::254]", 80)).toEqual({ ok: false, reason: "denied" });
    expect(await decide("93.184.216.34", 25)).toEqual({ ok: false, reason: "denied" });
    expect(await decide("127.0.0.1", 4000)).toEqual({ ok: false, reason: "denied" });
    expect(await decide("127.0.0.1", 5432)).toEqual({ ok: false, reason: "denied" });
    expect(await decide("::ffff:169.254.169.254", 80)).toEqual({ ok: false, reason: "denied" });
  });

  it("allows private ranges and non-system loopback dev servers", async () => {
    expect(await decide("10.0.0.5", 3000)).toEqual({ ok: true, address: "10.0.0.5", family: 4 });
    expect(await decide("127.0.0.1", 5173)).toEqual({ ok: true, address: "127.0.0.1", family: 4 });
    expect(await decide("example.com", 443)).toEqual({ ok: true, address: "93.184.216.34", family: 4 });
  });

  it("denies Matrix's own loopback services: browser stack, code-server, the Connect tunnel and cloudflared metrics", async () => {
    for (const port of [6901, 8730, 9222, 8787, 8788, 8790, 20241]) {
      expect(await decide("127.0.0.1", port)).toEqual({ ok: false, reason: "denied" });
    }
  });

  // Detects: a routed tab reaching a Matrix-managed agent listener, or the shell on the port its launcher really uses.
  it("denies the OpenClaw gateway and the Hermes dashboard on loopback", async () => {
    for (const port of [18789, 9119]) expect(await decide("127.0.0.1", port)).toEqual({ ok: false, reason: "denied" });
  });

  // Detects: a routed tab reaching the gateway and code-server through the nginx in front of them.
  it("denies every port the generated nginx configs listen on, on loopback and on this computer's own address", async () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const sources = ["scripts/install-server.sh", "distro/customer-vps/cloud-init.yaml", "distro/customer-vps/host-bin/matrix-connect.mjs"]
      .map((file) => readFileSync(join(root, file), "utf8")).join("\n");
    const tunnel = /TUNNEL_LISTEN = '127\.0\.0\.1:(\d+)'/.exec(sources)?.[1];
    // `listen 80 default_server;`, `listen 127.0.0.1:80 …;`, `listen 443 ssl http2;` (unix sockets have no port).
    const ports = new Set([...sources.matchAll(/\blisten\s+(?:[\d.]+:)?(\d{2,5})\b/g)].map((match) => Number(match[1])));
    if (tunnel) ports.add(Number(tunnel));
    expect([...ports].sort((left, right) => left - right)).toEqual([80, 443, 8790]);
    const own = createEgressPolicy({ selfPorts: [4000], ownAddresses: () => ["203.0.113.9"] });
    for (const port of ports) {
      expect(await own("127.0.0.1", port)).toEqual({ ok: false, reason: "denied" });
      expect(await own("::1", port)).toEqual({ ok: false, reason: "denied" });
      expect(await own("203.0.113.9", port)).toEqual({ ok: false, reason: "denied" });
    }
    // The web itself stays reachable.
    expect(await decide("example.com", 80)).toEqual({ ok: true, address: "93.184.216.34", family: 4 });
    expect(await decide("example.com", 443)).toEqual({ ok: true, address: "93.184.216.34", family: 4 });
  });

  it("reserves the ports the host launchers configure: PORT, SHELL_PORT and the code-server pair", async () => {
    // distro/customer-vps/host-bin/matrix-shell reads SHELL_PORT; MATRIX_SHELL_PORT is the older name.
    expect(reservedSelfPorts({ PORT: "4100", SHELL_PORT: "3100", MATRIX_SHELL_PORT: "3200", MATRIX_CODE_SERVER_PORT: "8900", MATRIX_CODE_SERVER_UPSTREAM_PORT: "8901" })).toEqual([4100, 3100, 8900, 8901]);
    expect(reservedSelfPorts({ MATRIX_SHELL_PORT: "3200" })).toEqual([4000, 3200, 8787, 8788]);
    expect(reservedSelfPorts({ SHELL_PORT: "not a port", PORT: "0" })).toEqual([4000, 3000, 8787, 8788]);
    const configured = createEgressPolicy({ selfPorts: reservedSelfPorts({ SHELL_PORT: "3100" }) });
    expect(await configured("127.0.0.1", 3100)).toEqual({ ok: false, reason: "denied" });
    expect(await configured("127.0.0.1", 3000)).toEqual({ ok: true, address: "127.0.0.1", family: 4 });
  });

  it("denies this computer's own system ports through its LAN address too", async () => {
    const own = createEgressPolicy({ selfPorts: [4000], ownAddresses: () => ["10.0.0.7"] });
    expect(await own("10.0.0.7", 22)).toEqual({ ok: false, reason: "denied" });
    expect(await own("10.0.0.7", 4000)).toEqual({ ok: false, reason: "denied" });
    expect(await own("10.0.0.7", 5173)).toEqual({ ok: true, address: "10.0.0.7", family: 4 });
    expect(await own("10.0.0.8", 22)).toEqual({ ok: true, address: "10.0.0.8", family: 4 });
  });

  it("pins the resolved address and refuses a name whose answer includes a denied address", async () => {
    let lookups = 0;
    const rebinding = createEgressPolicy({
      selfPorts: [],
      resolve: async () => { lookups += 1; return lookups === 1 ? [{ address: "1.2.3.4", family: 4 }, { address: "169.254.169.254", family: 4 }] : [{ address: "1.2.3.4", family: 4 }]; },
    });
    expect(await rebinding("evil.test", 80)).toEqual({ ok: false, reason: "denied" });
    const pinned = createEgressPolicy({ selfPorts: [], resolve: async () => [{ address: "1.2.3.4", family: 4 }] });
    expect(await pinned("ok.test", 80)).toEqual({ ok: true, address: "1.2.3.4", family: 4 });
  });
});

describe("WS-9 C2 route tickets", () => {
  it("is single use, expires in 60 s and binds to its owner", () => {
    let time = 1_000;
    const tickets = createRouteTickets(() => time);
    const { ticket } = tickets.mint("owner-1");
    expect(tickets.redeem(ticket)).toBe("owner-1");
    expect(tickets.redeem(ticket)).toBeNull();
    const late = tickets.mint("owner-1");
    time += 60_001;
    expect(tickets.redeem(late.ticket)).toBeNull();
    expect(tickets.redeem("x".repeat(40))).toBeNull();
  });
});

describe("WS-9 C2 route session", () => {
  let server: Server;
  let port: number;
  let sent: RouteFrame[];
  let closedWith: number | null;
  const timers: Array<() => void> = [];

  beforeEach(async () => {
    sent = [];
    closedWith = null;
    timers.length = 0;
    server = createServer((socket) => socket.on("data", (data) => socket.write(Buffer.concat([Buffer.from("echo:"), data]))));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function session(ownerId = "owner-1", ticketOwner: string | null = "owner-1") {
    return createRouteSession({
      ownerId,
      redeemTicket: (ticket) => ticket === "good-ticket" ? ticketOwner : null,
      decide: createEgressPolicy({ selfPorts: [] }),
      transport: {
        send: (frame) => { const decoded = decodeRouteFrame(frame); if (decoded) sent.push({ ...decoded, payload: decoded.payload.slice() }); },
        close: (code) => { closedWith = code; },
      },
      setTimer: (callback) => { timers.push(callback); return { cancel: () => {} }; },
    });
  }

  const waitFor = async (predicate: () => boolean) => {
    for (let attempt = 0; attempt < 200 && !predicate(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(predicate()).toBe(true);
  };

  it("carries a TCP stream to an allowed target after a valid ticket", async () => {
    const route = session();
    route.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
    expect(sent.at(-1)?.type).toBe(ROUTE_FRAME.AUTH_OK);
    route.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 1, JSON.stringify({ host: "127.0.0.1", port })));
    await waitFor(() => sent.some((frame) => frame.type === ROUTE_FRAME.OPENED && frame.streamId === 1));
    route.handle(encodeRouteFrame(ROUTE_FRAME.DATA, 1, "hello"));
    await waitFor(() => sent.some((frame) => frame.type === ROUTE_FRAME.DATA));
    expect(new TextDecoder().decode(sent.find((frame) => frame.type === ROUTE_FRAME.DATA)!.payload)).toBe("echo:hello");
    route.shutdown("route_lost");
    expect(closedWith).toBe(1000);
  });

  it("refuses a denied target with a close frame and keeps the session", async () => {
    const route = session();
    route.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
    route.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 2, JSON.stringify({ host: "169.254.169.254", port: 80 })));
    await waitFor(() => sent.some((frame) => frame.type === ROUTE_FRAME.CLOSE && frame.streamId === 2));
    expect(routeFrameJson(sent.find((frame) => frame.streamId === 2)!)).toEqual({ code: "denied" });
    expect(closedWith).toBeNull();
  });

  it("closes the socket for a missing, foreign or late ticket", () => {
    const noAuth = session();
    noAuth.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 1, JSON.stringify({ host: "127.0.0.1", port })));
    expect(closedWith).toBe(1008);

    closedWith = null;
    const foreign = session("owner-1", "owner-2");
    foreign.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
    expect(closedWith).toBe(1008);

    closedWith = null;
    session();
    timers.forEach((fire) => fire());
    expect(closedWith).toBe(1008);
  });

  it("closes on a malformed or oversized frame", () => {
    const route = session();
    route.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
    route.handle(new Uint8Array([99, 0, 0, 0, 1]));
    expect(closedWith).toBe(1008);
    expect(() => encodeRouteFrame(ROUTE_FRAME.DATA, 1, new Uint8Array(ROUTE_FRAME_MAX_BYTES))).toThrow(RangeError);
    expect(decodeRouteFrame(new Uint8Array(ROUTE_FRAME_MAX_BYTES + 1))).toBeNull();
  });

  it("limits new streams to 50 per second", async () => {
    const route = session();
    route.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
    for (let streamId = 1; streamId <= 51; streamId += 1) {
      route.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, streamId, JSON.stringify({ host: "127.0.0.1", port })));
    }
    await waitFor(() => sent.some((frame) => frame.streamId === 51 && frame.type === ROUTE_FRAME.CLOSE));
    expect(routeFrameJson(sent.find((frame) => frame.streamId === 51 && frame.type === ROUTE_FRAME.CLOSE)!)).toEqual({ code: "limit" });
    route.shutdown();
  });

  it("refuses a duplicate OPEN while the first is still being decided, and honours a CLOSE meanwhile", async () => {
    let release!: () => void;
    const decided = new Promise<void>((resolve) => { release = resolve; });
    const slow = createRouteSession({
      ownerId: "owner-1",
      redeemTicket: () => "owner-1",
      decide: async () => { await decided; return { ok: true, address: "127.0.0.1", family: 4 }; },
      transport: {
        send: (frame) => { const decoded = decodeRouteFrame(frame); if (decoded) sent.push({ ...decoded, payload: decoded.payload.slice() }); },
        close: (code) => { closedWith = code; },
      },
      setTimer: (callback) => { timers.push(callback); return { cancel: () => {} }; },
    });
    slow.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
    slow.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 3, JSON.stringify({ host: "127.0.0.1", port })));
    slow.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 3, JSON.stringify({ host: "127.0.0.1", port })));
    expect(routeFrameJson(sent.find((frame) => frame.streamId === 3 && frame.type === ROUTE_FRAME.CLOSE)!)).toEqual({ code: "invalid" });
    slow.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 4, JSON.stringify({ host: "127.0.0.1", port })));
    slow.handle(encodeRouteFrame(ROUTE_FRAME.CLOSE, 4, JSON.stringify({ code: "closed" })));
    release();
    await waitFor(() => sent.some((frame) => frame.type === ROUTE_FRAME.OPENED && frame.streamId === 3));
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Only the first stream 3 exists; stream 4 was closed before it opened.
    expect(slow.streamCount()).toBe(1);
    expect(sent.some((frame) => frame.type === ROUTE_FRAME.OPENED && frame.streamId === 4)).toBe(false);
    slow.shutdown();
  });

  it("closes a stream whose target stops reading instead of queueing without bound", async () => {
    const accepted: import("node:net").Socket[] = [];
    const stalled = createServer((socket) => { accepted.push(socket); socket.pause(); });
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
    const stalledPort = (stalled.address() as { port: number }).port;
    try {
      const route = session();
      route.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
      route.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 9, JSON.stringify({ host: "127.0.0.1", port: stalledPort })));
      await waitFor(() => sent.some((frame) => frame.type === ROUTE_FRAME.OPENED && frame.streamId === 9));
      const chunk = new Uint8Array(ROUTE_FRAME_MAX_BYTES - 64);
      const limited = () => sent.some((frame) => frame.streamId === 9 && frame.type === ROUTE_FRAME.CLOSE);
      for (let sentBytes = 0; sentBytes < 256 * 1024 * 1024 && !limited(); sentBytes += chunk.byteLength) {
        route.handle(encodeRouteFrame(ROUTE_FRAME.DATA, 9, chunk));
      }
      const closeFrame = sent.find((frame) => frame.streamId === 9 && frame.type === ROUTE_FRAME.CLOSE);
      expect(closeFrame ? routeFrameJson(closeFrame) : sent.map((frame) => frame.type)).toEqual({ code: "limit" });
      route.shutdown();
    } finally {
      for (const socket of accepted) socket.destroy();
      await new Promise<void>((resolve) => stalled.close(() => resolve()));
    }
  });

  it("drains every stream with a close frame on shutdown", async () => {
    const route = session();
    route.handle(encodeRouteFrame(ROUTE_FRAME.AUTH, 0, "good-ticket"));
    route.handle(encodeRouteFrame(ROUTE_FRAME.OPEN, 7, JSON.stringify({ host: "127.0.0.1", port })));
    await waitFor(() => route.streamCount() === 1);
    route.shutdown("route_lost");
    expect(routeFrameJson(sent.filter((frame) => frame.streamId === 7 && frame.type === ROUTE_FRAME.CLOSE).at(-1)!)).toEqual({ code: "route_lost" });
    expect(route.streamCount()).toBe(0);
  });
});

describe("WS-9 C2 routed-browser switch", () => {
  it("is on with all, off with the named kill flag or the host env", async () => {
    const { routedBrowserEnabled } = await import("../../packages/gateway/src/server/ws9-routes.js");
    expect(await routedBrowserEnabled({ MATRIX_FLAGS: "all" })).toBe(true);
    expect(await routedBrowserEnabled({ MATRIX_FLAGS: "all,ws9_routed_browser_kill" })).toBe(false);
    expect(await routedBrowserEnabled({ MATRIX_FLAGS: "all", MATRIX_WS9_ROUTED_BROWSER: "off" })).toBe(false);
    expect(await routedBrowserEnabled({ MATRIX_FLAGS: "studio_v2" })).toBe(false);
  });
});
