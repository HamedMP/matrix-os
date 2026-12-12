import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createTerminalSearchRoutes, type TerminalSearchRuntime } from "../../packages/gateway/src/terminal-search/search-routes.js";

const EMPTY = { hits: [], nextCursor: null, searchedTerminals: 1, partial: false, observedAt: "2026-12-08T01:00:00.000Z" };

function app(runtime: TerminalSearchRuntime, userId = "owner") {
  const hono = new Hono();
  hono.route("/api/terminal/search", createTerminalSearchRoutes({
    runtime, getPrincipal: () => ({ userId, source: "jwt" }), terminalOwnerIds: ["owner"], enabled: () => true,
  }));
  return hono;
}

describe("GET /api/terminal/search", () => {
  // Detects a flag check that is not awaited: a pending Promise is truthy and would leave the route on.
  it("answers 503 when the async feature gate says off", async () => {
    let searched = false;
    const hono = new Hono();
    hono.route("/api/terminal/search", createTerminalSearchRoutes({
      runtime: { search: async () => { searched = true; return EMPTY; } },
      getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"], enabled: async () => false,
    }));
    expect((await hono.request("/api/terminal/search?q=abc")).status).toBe(503);
    expect(searched).toBe(false);
  });

  it("q > 128 chars → 400 invalid_request without zod issues", async () => {
    const res = await app({ search: async () => EMPTY }).request(`/api/terminal/search?q=${"a".repeat(129)}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
  });

  it("a third concurrent search from one owner → 429 rate_limited", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    const hono = app({ search: async () => { await gate; return EMPTY; } });
    const first = hono.request("/api/terminal/search?q=a");
    const second = hono.request("/api/terminal/search?q=b");
    await new Promise((done) => setTimeout(done, 10));
    const third = await hono.request("/api/terminal/search?q=c");
    expect(third.status).toBe(429);
    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect((await hono.request("/api/terminal/search?q=d")).status).toBe(200);
  });

  it("passes filters through and refuses collaborators", async () => {
    let seen: unknown;
    const hono = app({ search: async (input) => { seen = input; return EMPTY; } });
    await hono.request("/api/terminal/search?q=deploy&limit=5&agentsOnly=true&since=2026-12-08T00:00:00.000Z&computer=main");
    expect(seen).toEqual({ q: "deploy", limit: 5, agentsOnly: true, since: "2026-12-08T00:00:00.000Z", computer: "main" });
    expect((await app({ search: async () => EMPTY }, "guest").request("/api/terminal/search?q=a")).status).toBe(403);
  });

  it("503 when the runtime times out or has no search, never an empty success", async () => {
    expect((await app({ search: async () => null }).request("/api/terminal/search?q=a")).status).toBe(503);
    const slow = await app({ search: () => new Promise(() => undefined) }).request("/api/terminal/search?q=a");
    expect(slow.status).toBe(503);
    expect(await slow.json()).toEqual({ error: "runtime_unavailable" });
  }, 10_000);
});
