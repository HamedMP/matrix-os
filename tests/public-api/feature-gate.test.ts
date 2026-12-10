import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFeatureGate, FLAG_SNAPSHOT_RETRY_MS, FLAG_SNAPSHOT_TTL_MS } from "../../packages/gateway/src/public-api/feature-gate";

const platform = { platformInternalUrl: "https://platform.internal", upgradeToken: "tok", handle: "alice" };
const respond = (flags: unknown, status = 200) => new Response(JSON.stringify({ flags }), { status, headers: { "content-type": "application/json" } });

afterEach(() => { vi.restoreAllMocks(); });

describe("featureGate", () => {
  it("reads off before any snapshot and with no platform configured", async () => {
    const gate = createFeatureGate({ env: {} });
    expect(await gate.isEnabled("studio_v2")).toBe(false);
    expect((await gate.snapshot()).source).toBe("none");
  });

  it("fetches the owner's snapshot with the machine token and a timeout", async () => {
    const fetch = vi.fn(async () => respond({ studio_v2: true, studio_v2_api: true, unknown_flag: true }));
    const gate = createFeatureGate({ env: {}, ...platform, fetch });
    expect(await gate.isEnabled("studio_v2_api")).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://platform.internal/internal/containers/alice/feature-flags");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.redirect).toBe("error");
  });

  it("shares a successful cold refresh across concurrent flag reads", async () => {
    const response = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => response.promise);
    const gate = createFeatureGate({ env: {}, ...platform, fetch });
    const first = gate.isEnabled("studio_v2_api");
    const second = gate.isEnabled("studio_v2_api");
    response.resolve(respond({ studio_v2: true, studio_v2_api: true }));
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps the last good snapshot when the platform fails, and caches for 60 s", async () => {
    let now = 0;
    const fetch = vi.fn(async () => respond({ studio_v2: true, studio_v2_api: true }));
    const gate = createFeatureGate({ env: {}, ...platform, fetch, now: () => now });
    expect(await gate.isEnabled("studio_v2_api")).toBe(true);
    now += FLAG_SNAPSHOT_TTL_MS - 1;
    await gate.snapshot();
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetch.mockImplementation(async () => { throw new TypeError("network down"); });
    now += 2;
    const snapshot = await gate.snapshot();
    expect(snapshot.flags.studio_v2_api).toBe(true);
    expect(snapshot.source).toBe("last_known_good");
    // A failing platform is retried no faster than the retry window.
    await gate.snapshot();
    expect(fetch).toHaveBeenCalledTimes(2);
    now += FLAG_SNAPSHOT_RETRY_MS;
    await gate.snapshot();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("lets the env kill switch beat the platform snapshot", async () => {
    const gate = createFeatureGate({ env: { MATRIX_PUBLIC_API: "off" }, ...platform, fetch: async () => respond({ studio_v2: true, studio_v2_api: true }) });
    expect(await gate.isEnabled("studio_v2_api")).toBe(false);
    expect(await gate.isEnabled("studio_v2")).toBe(true);
  });

  it("requires a fresh platform grant even when the host turns all dev flags on", async () => {
    let now = 0;
    const fetch = vi.fn(async () => respond({ studio_v2: true, studio_v2_lifecycle: true, claude_pool_profiles: true }));
    const env = { MATRIX_FLAGS: "all" };
    const flag = "claude_pool_profiles";
    expect(await createFeatureGate({ env }).isFreshPlatformFlagEnabled(flag)).toBe(false);
    const gate = createFeatureGate({ env, ...platform, fetch, now: () => now });
    expect(await gate.isFreshPlatformFlagEnabled(flag)).toBe(true);
    now += FLAG_SNAPSHOT_TTL_MS;
    fetch.mockResolvedValueOnce(respond({}, 503));
    expect(await gate.isFreshPlatformFlagEnabled(flag)).toBe(false);
    expect(await gate.isEnabled(flag)).toBe(true);
    now += FLAG_SNAPSHOT_RETRY_MS;
    fetch.mockResolvedValueOnce(respond({ studio_v2: true, claude_pool_profiles: true }));
    expect(await gate.isFreshPlatformFlagEnabled(flag)).toBe(false);
  });

  it("ignores a malformed or refused snapshot", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await createFeatureGate({ env: {}, ...platform, fetch: async () => respond({ studio_v2: "yes" }) }).isEnabled("studio_v2")).toBe(false);
    expect(await createFeatureGate({ env: {}, ...platform, fetch: async () => respond({ studio_v2: true }, 401) }).isEnabled("studio_v2")).toBe(false);
  });

  // Fault: a disabled feature answering 404 looks like missing data to clients.
  it("answers 503 unavailable, never 404, while off", async () => {
    const app = new Hono();
    app.get("/x", createFeatureGate({ env: {} }).require("studio_v2_api"), (c) => c.text("on"));
    const response = await app.request("/x");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: { code: "unavailable", message: "This is unavailable right now" } });
    const on = new Hono();
    on.get("/x", createFeatureGate({ env: { MATRIX_FLAGS: "studio_v2,studio_v2_api" } }).require("studio_v2_api"), (c) => c.text("on"));
    expect(await (await on.request("/x")).text()).toBe("on");
  });
});
