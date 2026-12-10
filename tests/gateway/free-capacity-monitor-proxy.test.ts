import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { registerBridgeDataRoutes } from "../../packages/gateway/src/server/bridge-routes.js";
import {
  FREE_CAPACITY_MONITOR_CONFIG_PATH,
  FREE_CAPACITY_MONITOR_URL,
} from "../../packages/gateway/src/server/free-capacity-monitor-proxy.js";

/**
 * The capacity monitor app reads the platform's free capacity summary through
 * `MatrixOS.proxyFetch` (ENG-735). Faults detected: the summary URL reachable
 * without the owner's monitor config, the read token reaching the app or the
 * response, the token sent to any other proxied URL, and a symlinked or
 * malformed config being trusted.
 */

const TOKEN = "t".repeat(40);
const proxyPath = (url: string) => `/api/bridge/proxy?url=${encodeURIComponent(url)}`;

describe("free capacity monitor through the app proxy", () => {
  let homePath: string;
  let app: Hono;

  beforeEach(async () => {
    homePath = await mkdtemp(join(tmpdir(), "matrix-capacity-monitor-"));
    await mkdir(join(homePath, "system"), { recursive: true });
    app = new Hono();
    registerBridgeDataRoutes(app, {
      homePath, queryEngine: null, appRegistry: null, kvStore: null,
      ensureAppProvisioned: async () => undefined, broadcast: vi.fn(),
      queryBodyLimit: bodyLimit({ maxSize: 1_000_000 }), dataBodyLimit: bodyLimit({ maxSize: 1_000_000 }),
      logUnexpectedJsonParseFailure: vi.fn(),
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homePath, { recursive: true, force: true });
  });

  const writeConfig = (value: unknown) =>
    writeFile(join(homePath, FREE_CAPACITY_MONITOR_CONFIG_PATH), typeof value === "string" ? value : JSON.stringify(value));

  it("refuses the summary URL while the owner has no monitor config, without any outbound fetch", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    const response = await app.request(proxyPath(FREE_CAPACITY_MONITOR_URL));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "url not allowed" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fetches the summary with the owner's token and returns only the data", async () => {
    await writeConfig({ token: TOKEN });
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ maxRuntimes: 300, secondHostRecommended: false }), { status: 200 }),
    );
    const response = await app.request(proxyPath(FREE_CAPACITY_MONITOR_URL));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ data: { maxRuntimes: 300, secondHostRecommended: false } });
    expect(body).not.toContain(TOKEN);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(FREE_CAPACITY_MONITOR_URL);
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(init).toMatchObject({ method: "GET", redirect: "error" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("never sends the token to another URL, even on the same host", async () => {
    await writeConfig({ token: TOKEN });
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    for (const url of [
      `${FREE_CAPACITY_MONITOR_URL}?extra=1`,
      `${FREE_CAPACITY_MONITOR_URL}/../free-tier/capacity`,
      FREE_CAPACITY_MONITOR_URL.replace("https:", "http:"),
      "https://app.matrix-os.com/internal/free-tier/invites",
    ]) {
      expect((await app.request(proxyPath(url))).status).toBe(403);
    }
    // An allowlisted public API still works, and never carries the token.
    await app.request(proxyPath("https://api.open-meteo.com/v1/forecast?latitude=1&longitude=1"));
    for (const [, init] of fetcher.mock.calls) expect(new Headers(init?.headers).get("authorization")).toBeNull();
  });

  it.each([
    ["malformed JSON", "{"],
    ["a short token", { token: "short" }],
    ["extra fields", { token: TOKEN, url: "https://example.com" }],
    ["an oversized file", { token: TOKEN, padding: "x".repeat(8_192) }],
  ])("ignores a config with %s", async (_name, value) => {
    await writeConfig(value);
    const fetcher = vi.spyOn(globalThis, "fetch");
    expect((await app.request(proxyPath(FREE_CAPACITY_MONITOR_URL))).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("ignores a symlinked config", async () => {
    const elsewhere = join(homePath, "elsewhere.json");
    await writeFile(elsewhere, JSON.stringify({ token: TOKEN }));
    await symlink(elsewhere, join(homePath, FREE_CAPACITY_MONITOR_CONFIG_PATH));
    const fetcher = vi.spyOn(globalThis, "fetch");
    expect((await app.request(proxyPath(FREE_CAPACITY_MONITOR_URL))).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("answers a coarse error when the platform refuses", async () => {
    await writeConfig({ token: TOKEN });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }));
    const response = await app.request(proxyPath(FREE_CAPACITY_MONITOR_URL));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "upstream request failed" });
  });
});
