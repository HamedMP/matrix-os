import { describe, expect, it, vi } from "vitest";
import { createTokenAuth } from "@matrix-os/client";

const SECRET = `mtx_live_${"a".repeat(52)}00000000`;
const reply = (accessToken: string, expiresAt: number, status = 200) =>
  new Response(JSON.stringify({ accessToken, expiresAt, scopes: ["system.read"], computers: null }), { status });

describe("token transport auth", () => {
  it("exchanges once, refreshes at 80% of the JWT's life, and sends the secret only in the body", async () => {
    let now = 0;
    const fetch = vi.fn(async () => reply(`jwt-${fetch.mock.calls.length}-${"x".repeat(20)}`, now + 300_000));
    const auth = createTokenAuth({ platformUrl: "https://api.example", token: SECRET, fetch: fetch as never, now: () => now });
    const first = await auth();
    expect(await auth()).toBe(first);
    now += 239_000;
    expect(await auth()).toBe(first);
    now += 2_000;
    expect(await auth()).not.toBe(first);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example/api/tokens/exchange");
    expect(url).not.toContain(SECRET);
    expect(JSON.parse(String(init.body))).toEqual({ token: SECRET });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  // Fault: a platform blip logs every outside agent out even though its JWT is still valid.
  it("keeps a still-valid JWT while the platform is down, then reports offline", async () => {
    let now = 0;
    let down = false;
    const fetch = vi.fn(async () => { if (down) throw new TypeError("fetch failed"); return reply(`jwt-ok-${"x".repeat(20)}`, now + 300_000); });
    const auth = createTokenAuth({ platformUrl: "https://api.example", token: SECRET, fetch: fetch as never, now: () => now });
    const jwt = await auth();
    down = true;
    now += 250_000;
    expect(await auth()).toBe(jwt);
    now += 60_000;
    await expect(auth()).rejects.toMatchObject({ code: "offline" });
  });

  it("surfaces a revoked token as unauthorized", async () => {
    const auth = createTokenAuth({ platformUrl: "https://api.example", token: SECRET, fetch: (async () => new Response("{}", { status: 401 })) as never });
    await expect(auth()).rejects.toMatchObject({ code: "unauthorized" });
  });
});
