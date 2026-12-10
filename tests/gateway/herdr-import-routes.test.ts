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

describe("POST /api/terminal/herdr-import/adopt and /unadopt", () => {
  const SPACE = "spe474ff3ac540877c875fedcb7c2b6d4a";
  function adoptApp(options: { user?: string; enabled?: boolean; adopt?: () => Promise<unknown>; unadopt?: () => Promise<unknown> } = {}) {
    const adopt = vi.fn(options.adopt ?? (async () => ({ workspace: { id: "tws_x" }, tabs: [], skipped: [] })));
    const unadopt = vi.fn(options.unadopt ?? (async () => ({ released: [], failed: [] })));
    const routes = createHerdrImportRoutes({
      enabled: options.enabled ?? true, list: async () => sessions, adopt, unadopt,
      getPrincipal: () => ({ userId: options.user ?? "owner" }) as never, terminalOwnerIds: ["owner"],
    });
    const hono = new Hono().route("/api/terminal/herdr-import", routes);
    const post = (path: string, body: unknown) => hono.request(`/api/terminal/herdr-import${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { post, adopt, unadopt };
  }

  it("adopts a space minus a checklist for the owner, with a strict body", async () => {
    const h = adoptApp();
    const ok = await h.post("/adopt", { session: "default", spaceId: SPACE, exclude: ["t3"] });
    expect(ok.status).toBe(200);
    expect(h.adopt).toHaveBeenCalledWith({ session: "default", spaceId: SPACE, exclude: ["t3"] });
    expect((await h.post("/adopt", { session: "default", spaceId: SPACE, exclude: [], extra: 1 })).status).toBe(400);
    expect((await h.post("/adopt", { session: "../x", spaceId: SPACE, exclude: [] })).status).toBe(400);
    expect((await h.post("/unadopt", { workspaceId: "tws_0123456789abcdef0123456789abcdef" })).status).toBe(200);
  });

  it("is not found for anyone but the owner or with the import off, and maps runtime errors generically", async () => {
    expect((await adoptApp({ user: "someone" }).post("/adopt", { session: "default", spaceId: SPACE, exclude: [] })).status).toBe(404);
    expect((await adoptApp({ enabled: false }).post("/adopt", { session: "default", spaceId: SPACE, exclude: [] })).status).toBe(404);
    expect((await adoptApp({ adopt: async () => null }).post("/adopt", { session: "default", spaceId: SPACE, exclude: [] })).status).toBe(404);
    const { TerminalRuntimeError } = await import("../../packages/terminal-runtime/src/errors.js");
    const missing = adoptApp({ adopt: async () => { throw new TerminalRuntimeError("not_found"); } });
    expect((await missing.post("/adopt", { session: "default", spaceId: SPACE, exclude: [] })).status).toBe(404);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = adoptApp({ adopt: async () => { throw new Error("connect ENOENT /run/user/1001/herdr-core/default.sock"); } });
    const response = await broken.post("/adopt", { session: "default", spaceId: SPACE, exclude: [] });
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("ENOENT");
    error.mockRestore();
  });

  it("refuses an oversized body", async () => {
    const h = adoptApp();
    const response = await h.post("/adopt", { session: "default", spaceId: SPACE, exclude: Array.from({ length: 5_000 }, (_, i) => `t${i.toString(36)}`) });
    expect(response.status).toBe(413);
    expect(h.adopt).not.toHaveBeenCalled();
  });
});
