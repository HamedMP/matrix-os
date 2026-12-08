import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  HerdrRouteDescriptorSchema, createHerdrTicketVerifier, issueHerdrTicket, loadHerdrTicketKey,
  type HerdrDirectDescriptor,
} from "../../packages/contracts/src/herdr-direct.js";
import { createHerdrDirectRoutes, type HerdrDirectComputer } from "../../packages/platform/src/herdr-direct-route.js";
import { requestHerdrRoute } from "../../packages/client/src/terminals/herdr-route.js";

const computerId = "c210710d-4c44-4bf8-ac38-e5dc264e7939";
const ownerId = "user_owner";
const key = "a".repeat(32);
const pin = "f".repeat(64);
const now = 1_800_000_000_000;
const audience = { computerId, ownerId };
const path = `/api/computers/${computerId}/herdr-route`;
const machine: HerdrDirectComputer = {
  ...audience, handle: "my-computer", status: "running", substrate: "vps",
  publicIPv4: "192.0.2.15", publicIPv6: null, ingressHost: null, tunnelHost: null,
};
const env = {
  HERDR_DIRECT_TICKET_KEY: JSON.stringify({ [computerId]: key }),
  HERDR_DIRECT_ENDPOINTS: JSON.stringify({
    [computerId]: { certSha256: pin, tlsServerName: "gateway.matrix-os.com" },
  }),
};

function fixture(changes: Partial<HerdrDirectComputer> = {}, options: {
  subject?: string; enabled?: boolean | undefined; configured?: boolean; env?: NodeJS.ProcessEnv;
} = {}) {
  const evaluate = vi.fn(async () => options.enabled);
  const loadComputer = vi.fn(async () => ({ ...machine, ...changes }));
  const app = new Hono();
  app.route("/", createHerdrDirectRoutes({
    env: options.env ?? env, now: () => now, loadComputer,
    verifyOwner: async () => options.subject ?? ownerId,
    flags: { configured: options.configured ?? true, evaluate, onFlagChange: () => () => undefined, shutdown: async () => undefined },
  }));
  return { app, evaluate, loadComputer, request: (init: RequestInit = {}) => app.request(path, { method: "POST", ...init }) };
}

async function descriptor(f: ReturnType<typeof fixture>): Promise<HerdrDirectDescriptor> {
  const res = await f.request();
  expect(res.headers.get("cache-control")).toBe("no-store");
  const parsed = HerdrRouteDescriptorSchema.parse(await res.json());
  expect("url" in parsed).toBe(true);
  if (!("url" in parsed)) throw new Error("expected a direct descriptor");
  return parsed;
}

describe("Herdr route descriptors", () => {
  it("uses a Hetzner public IP and configured gateway pin without an outbound request", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const result = await descriptor(fixture({}, { enabled: true }));
      expect(result).toMatchObject({
        url: "wss://192.0.2.15/ws/herdr/direct", tlsServerName: "gateway.matrix-os.com", certSha256: pin,
        expiresAt: new Date(now + 60_000).toISOString(),
      });
      const ticket = await createHerdrTicketVerifier({ ...audience, key, bootAt: now, now: () => now }).consume(result.ticket);
      expect(ticket).toMatchObject({ ...audience, iat: now, jti: expect.any(String) });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("uses registered metal ingress, HTTP Host and host pin", async () => {
    const hostPin = "e".repeat(64);
    const metalEnv = { ...env, HERDR_DIRECT_ENDPOINTS: JSON.stringify({
      [computerId]: { certSha256: hostPin, hostHeader: "guest-70a6.ingress.example.com" },
    }) };
    expect(await descriptor(fixture({ substrate: "metal", ingressHost: "metal-1.example.com:8443" }, {
      enabled: true, env: metalEnv,
    }))).toMatchObject({
      url: "wss://metal-1.example.com:8443/ws/herdr/direct", tlsServerName: "metal-1.example.com",
      hostHeader: "guest-70a6.ingress.example.com", certSha256: hostPin,
    });
  });

  it("uses a registered self-host tunnel, with relay fallback when absent", async () => {
    expect(await descriptor(fixture({ substrate: "owned", tunnelHost: "t-82e879.owned.example.com" }, { enabled: true })))
      .toMatchObject({ url: "wss://t-82e879.owned.example.com/ws/herdr/direct", tlsServerName: "t-82e879.owned.example.com", certSha256: pin });
    const res = await fixture({ substrate: "owned" }, { enabled: true }).request();
    expect(await res.json()).toEqual({ kind: "relay_only" });
  });

  it("refuses a collaborator before flag evaluation and ticket issuance", async () => {
    const f = fixture({}, { subject: "user_collaborator", enabled: true });
    const res = await f.request();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect(f.evaluate).not.toHaveBeenCalled();
  });

  it.each([false, undefined])("uses relay when the local PostHog flag returns %s", async (enabled) => {
    const f = fixture({}, { enabled });
    expect(await (await f.request()).json()).toEqual({ kind: "relay_only" });
    expect(f.evaluate).toHaveBeenCalledWith("terminal_direct_link", { distinctId: ownerId });
  });

  it("uses relay without configured local flag evaluation or a computer-specific key", async () => {
    for (const f of [fixture({}, { enabled: true, configured: false }), fixture({}, { enabled: true, env: { ...env, HERDR_DIRECT_TICKET_KEY: key } })]) {
      expect(await (await f.request()).json()).toEqual({ kind: "relay_only" });
    }
  });

  it("rejects per-handle hostnames and descriptors with insecure or credential-bearing URLs", async () => {
    const res = await fixture({ substrate: "owned", tunnelHost: "my-computer.matrix-os.com" }, { enabled: true }).request();
    expect(await res.json()).toEqual({ kind: "relay_only" });
    const result = await descriptor(fixture({}, { enabled: true }));
    for (const url of ["ws://gateway.example/ws/herdr/direct", "wss://user@host/ws/herdr/direct", "wss://host/ws/herdr/direct?ticket=secret"]) {
      expect(HerdrRouteDescriptorSchema.safeParse({ ...result, url }).success).toBe(false);
    }
  });

  it("rejects unexpected input and oversized bodies and throttles per owner", async () => {
    const f = fixture({}, { enabled: true });
    expect((await f.app.request("/api/computers/INVALID!/herdr-route", { method: "POST" })).status).toBe(400);
    expect((await f.request({ body: "x".repeat(4_097) })).status).toBe(413);
    expect((await f.app.request(`${path}?ticket=secret`, { method: "POST" })).status).toBe(400);
    const results = await Promise.all(Array.from({ length: 31 }, () => f.request()));
    expect(results.map((res) => res.status)).toEqual([...Array(30).fill(200), 429]);
  });

  it("round trips via the typed client and validates the response", async () => {
    const { app } = fixture({}, { enabled: true });
    const send = vi.fn<typeof fetch>((url, options) => app.request(String(url), options));
    await expect(requestHerdrRoute({ platformUrl: "https://api.example.com", computerId, fetch: send }))
      .resolves.toMatchObject({ certSha256: pin });
    expect(send.mock.calls[0]?.[1]).toMatchObject({ method: "POST", signal: expect.any(AbortSignal) });
    await expect(requestHerdrRoute({
      platformUrl: "https://api.example.com", computerId, fetch: async () => Response.json({ url: "ws://host" }),
    })).rejects.toThrow("unavailable");
  });
});

describe("Herdr direct tickets", () => {
  it("reads a bounded strong key and gives each ticket a unique jti", async () => {
    expect(loadHerdrTicketKey({ HERDR_DIRECT_TICKET_KEY: key })).toBe(key);
    expect(loadHerdrTicketKey({ HERDR_DIRECT_TICKET_KEY: "short" })).toBeNull();
    const [first, second] = await Promise.all([
      issueHerdrTicket(audience, key, now), issueHerdrTicket(audience, key, now),
    ]);
    expect(first.ticket).not.toBe(second.ticket);
  });

  it("honors 60s expiry with 5s clock skew in both directions", async () => {
    const { ticket } = await issueHerdrTicket(audience, key, now);
    for (const [offset, valid] of [[-5_001, false], [-5_000, true], [60_000, true], [65_000, true], [65_001, false]] as const) {
      const verify = createHerdrTicketVerifier({ ...audience, key, bootAt: now - 1, now: () => now + offset });
      expect(Boolean(await verify.consume(ticket))).toBe(valid);
    }
  });

  it("accepts the previous key for one TTL following rotation", async () => {
    const old = "b".repeat(32);
    const rotatedAt = now + 1;
    const { ticket } = await issueHerdrTicket(audience, old, now);
    const check = (offset: number) => createHerdrTicketVerifier({
      ...audience, key, previous: { key: old, rotatedAt }, bootAt: now, now: () => rotatedAt + offset,
    });
    expect(await check(60_000).consume(ticket)).toMatchObject({ iat: now });
    expect(await check(60_001).consume(ticket)).toBeNull();
    const signedAfterRotation = await issueHerdrTicket(audience, old, rotatedAt + 1);
    expect(await check(100).consume(signedAfterRotation.ticket)).toBeNull();
  });

  it("caps used IDs at 10k, preserves live replay records at capacity, and reclaims expired IDs", async () => {
    let time = now;
    const verify = createHerdrTicketVerifier({ ...audience, key, bootAt: now, now: () => time });
    const tickets = await Promise.all(Array.from({ length: 10_001 }, () => issueHerdrTicket(audience, key, now)));
    const claims = await Promise.all(tickets.map(({ ticket }) => verify.consume(ticket)));
    expect(claims.filter(Boolean)).toHaveLength(10_000);
    const first = tickets[claims.findIndex(Boolean)]!;
    expect(await verify.consume(first.ticket)).toBeNull();
    time += 65_001;
    expect(await verify.consume((await issueHerdrTicket(audience, key, time)).ticket)).toMatchObject({ iat: time });
  });
});
