import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:net";
import { ROUTE_FRAME, ROUTE_FRAME_MAX_BYTES, decodeRouteFrame, encodeRouteFrame, routeFrameJson, type RouteFrame } from "@matrix-os/contracts";
import { createEgressPolicy } from "../../packages/gateway/src/browser-route/egress-policy.js";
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
