// Detects (Herdr import phase 1): the owner's Herdr sessions listed to someone else, the
// list served with the import off, runtime/provider details leaking on failure, and every
// viewer costing a runtime read.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { HerdrImportSession } from "@matrix-os/contracts/terminal-agent-status";
import { createHerdrImportRoutes } from "../../packages/gateway/src/terminal/herdr-import-routes.js";

const sessions: HerdrImportSession[] = [{ session: "default", status: "ready", terminals: [] }];

function app(options: { enabled?: boolean; user?: string; list?: () => Promise<HerdrImportSession[] | null> } = {}) {
  let now = 0;
  const list = vi.fn(options.list ?? (async () => sessions));
  const routes = createHerdrImportRoutes({
    enabled: options.enabled ?? true,
    list,
    getPrincipal: () => ({ userId: options.user ?? "owner" }) as never,
    terminalOwnerIds: ["owner"],
    now: () => now,
  });
  const hono = new Hono().route("/api/terminal/herdr-import", routes);
  return { hono, list, advance: (ms: number) => { now += ms; } };
}

describe("GET /api/terminal/herdr-import", () => {
  it("lists the owner's Herdr sessions, one runtime read per 2 s", async () => {
    const h = app();
    const first = await h.hono.request("/api/terminal/herdr-import");
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ sessions });
    await h.hono.request("/api/terminal/herdr-import");
    expect(h.list).toHaveBeenCalledTimes(1);
    h.advance(2_000);
    await h.hono.request("/api/terminal/herdr-import");
    expect(h.list).toHaveBeenCalledTimes(2);
  });

  it("is not found for anyone but the owner, and with the import off on the gateway or the runtime", async () => {
    expect((await app({ user: "someone-else" }).hono.request("/api/terminal/herdr-import")).status).toBe(404);
    const off = app({ enabled: false });
    expect((await off.hono.request("/api/terminal/herdr-import")).status).toBe(404);
    expect(off.list).not.toHaveBeenCalled();
    expect((await app({ list: async () => null }).hono.request("/api/terminal/herdr-import")).status).toBe(404);
  });

  it("answers a generic 503 when the runtime fails, without its details", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await app({ list: async () => { throw new Error("connect ENOENT /run/matrix/terminal-runtime.sock"); } })
      .hono.request("/api/terminal/herdr-import");
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("ENOENT");
    error.mockRestore();
  });
});
