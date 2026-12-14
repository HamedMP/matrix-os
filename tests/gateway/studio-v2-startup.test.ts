import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { defineStudioV2Port, runStudioV2Modules, type StudioV2Module } from "../../packages/gateway/src/server/studio-v2-startup.js";

// Detects: a Studio v2 workstream module that throws or hangs taking the whole gateway down,
// shutdown running in the wrong order, or one module's close failure skipping the others.
const ctx = {} as never;

describe("runStudioV2Modules", () => {
  it("starts modules in order and closes them in reverse order", async () => {
    const calls: string[] = [];
    const mod = (id: string): StudioV2Module => ({
      id,
      start: async () => { calls.push(`start:${id}`); return { close: async () => { calls.push(`close:${id}`); } }; },
    });
    const started = await runStudioV2Modules(ctx, [mod("a"), mod("b"), mod("c")], { log: vi.fn() });
    expect(started.started).toEqual(["a", "b", "c"]);
    await started.close();
    expect(calls).toEqual(["start:a", "start:b", "start:c", "close:c", "close:b", "close:a"]);
  });

  it("isolates a module that fails to start and keeps starting the rest", async () => {
    const log = vi.fn();
    const started = await runStudioV2Modules(ctx, [
      { id: "broken", start: async () => { throw new Error("db password=secret"); } },
      { id: "ok", start: async () => undefined },
    ], { log });
    expect(started.started).toEqual(["ok"]);
    expect(started.failed).toEqual(["broken"]);
    expect(log).toHaveBeenCalledWith("Studio v2 module failed to start", "broken", expect.any(Error));
  });

  it("times out a module whose start never settles", async () => {
    vi.useFakeTimers();
    try {
      const log = vi.fn();
      const pending = runStudioV2Modules(ctx, [
        { id: "hangs", start: () => new Promise(() => undefined) },
        { id: "ok", start: async () => undefined },
      ], { log, startTimeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1001);
      const started = await pending;
      expect(started.failed).toEqual(["hangs"]);
      expect(started.started).toEqual(["ok"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps closing the other modules when one close fails", async () => {
    const log = vi.fn();
    const closed: string[] = [];
    const started = await runStudioV2Modules(ctx, [
      { id: "a", start: async () => ({ close: () => { closed.push("a"); } }) },
      { id: "b", start: async () => ({ close: async () => { throw new Error("boom"); } }) },
      { id: "c", start: async () => ({ close: () => { closed.push("c"); } }) },
    ], { log });
    await started.close();
    expect(closed).toEqual(["c", "a"]);
    expect(log).toHaveBeenCalledWith("Studio v2 module failed to close", "b", expect.any(Error));
  });

  it("rejects duplicate module ids so two workstreams cannot shadow each other", async () => {
    await expect(runStudioV2Modules(ctx, [
      { id: "x", start: async () => undefined },
      { id: "x", start: async () => undefined },
    ], { log: vi.fn() })).rejects.toThrow(/duplicate/i);
  });
});

describe("Studio v2 module ports", () => {
  // Detects: a consumer module (e.g. mobile push actions) unable to reach a producer
  // module's service (e.g. agent approvals) without server.ts or the composer importing it.
  it("lets an earlier module provide a typed port that a later module reads lazily", async () => {
    const APPROVALS = defineStudioV2Port<{ decide(id: string): string }>("agents.approvals");
    let read: (() => string | null) | undefined;
    await runStudioV2Modules(ctx, [
      { id: "consumer", start: async (moduleCtx) => { read = () => moduleCtx.ports.get(APPROVALS)?.decide("a1") ?? null; } },
      { id: "producer", start: async (moduleCtx) => { moduleCtx.ports.provide(APPROVALS, { decide: (id) => `ok:${id}` }); } },
    ], { log: vi.fn() });
    expect(read?.()).toBe("ok:a1");
  });

  it("refuses a second provider for the same port id", async () => {
    const log = vi.fn();
    const PORT = defineStudioV2Port<number>("x.port");
    const started = await runStudioV2Modules(ctx, [
      { id: "first", start: async (m) => { m.ports.provide(PORT, 1); } },
      { id: "second", start: async (m) => { m.ports.provide(PORT, 2); } },
    ], { log });
    expect(started.failed).toEqual(["second"]);
  });

  it("returns null for a port nobody provides", async () => {
    let value: unknown = "unset";
    await runStudioV2Modules(ctx, [
      { id: "consumer", start: async (m) => { value = m.ports.get(defineStudioV2Port<string>("missing.port")); } },
    ], { log: vi.fn() });
    expect(value).toBeNull();
  });
});

describe("Studio v2 composer lifetimes", () => {
  // Detects: a module whose start resolves after its timeout leaking an unclosed handle,
  // and one stuck close() blocking every later module's close and gateway shutdown.
  it("closes a handle that arrives after the start timeout", async () => {
    vi.useFakeTimers();
    try {
      const lateClose = vi.fn();
      let resolveStart: (value: { close: () => void }) => void = () => undefined;
      const log = vi.fn();
      const pending = runStudioV2Modules(ctx, [
        { id: "late", start: () => new Promise((resolve) => { resolveStart = resolve; }) },
      ], { log, startTimeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1001);
      const started = await pending;
      expect(started.failed).toEqual(["late"]);
      resolveStart({ close: lateClose });
      await vi.advanceTimersByTimeAsync(0);
      expect(lateClose).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting for a close that never settles and closes the rest", async () => {
    vi.useFakeTimers();
    try {
      const log = vi.fn();
      const closed: string[] = [];
      const started = await runStudioV2Modules(ctx, [
        { id: "a", start: async () => ({ close: () => { closed.push("a"); } }) },
        { id: "stuck", start: async () => ({ close: () => new Promise<void>(() => undefined) }) },
      ], { log, closeTimeoutMs: 500 });
      const closing = started.close();
      await vi.advanceTimersByTimeAsync(501);
      await closing;
      expect(closed).toEqual(["a"]);
      expect(log).toHaveBeenCalledWith("Studio v2 module failed to close", "stuck", expect.any(Error));
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops every provided port on close", async () => {
    const PORT = defineStudioV2Port<number>("y.port");
    let read: (() => number | null) | undefined;
    const started = await runStudioV2Modules(ctx, [
      { id: "p", start: async (m) => { m.ports.provide(PORT, 7); read = () => m.ports.get(PORT); } },
    ], { log: vi.fn() });
    expect(read?.()).toBe(7);
    await started.close();
    expect(read?.()).toBeNull();
  });
});

describe("Studio v2 route sealing", () => {
  it("only mounts routes from successful starts, behind the gateway middleware", async () => {
    const app = new Hono();
    app.use("/studio/*", async (c, next) => {
      if (c.req.header("authorization") !== "Bearer owner") return c.text("Unauthorized", 401);
      await next();
    });
    const started = await runStudioV2Modules({ app } as never, [
      { id: "broken", start: async (_services, routes) => {
        routes.get("/studio/broken", (c) => c.text("partial startup"));
        throw new Error("start failed");
      } },
      { id: "ready", start: async (_services, routes) => {
        routes.get("/studio/ready", (c) => c.text("ready"));
      } },
    ], { log: vi.fn() });
    expect(started.failed).toEqual(["broken"]);
    expect(started.started).toEqual(["ready"]);
    expect((await app.request("/studio/ready")).status).toBe(401);
    const headers = { authorization: "Bearer owner" };
    expect((await app.request("/studio/broken", { headers })).status).toBe(404);
    expect(await (await app.request("/studio/ready", { headers })).text()).toBe("ready");
  });

  // Detects: a module that times out, or registers later, adding routes after the gateway serves.
  it("refuses route registration from a module after its start timed out", async () => {
    vi.useFakeTimers();
    try {
      const app = new Hono();
      let finish: () => void = () => undefined;
      const log = vi.fn();
      const pending = runStudioV2Modules({ app } as never, [
        { id: "late", start: (_services, routes) => new Promise((resolve) => {
          finish = () => { routes.get("/late", (c) => c.text("late")); resolve(undefined); };
        }) },
      ], { log, startTimeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1001);
      await pending;
      expect(() => finish()).toThrow(/after startup/i);
      await vi.advanceTimersByTimeAsync(0);
      expect(app.routes).toEqual([]);
      expect(log).toHaveBeenCalledWith("Studio v2 module failed to start", "late", expect.any(Error));
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets modules register during start and refuses registration after startup ends", async () => {
    const app = new Hono();
    let later: (() => void) | undefined;
    await runStudioV2Modules({ app } as never, [
      { id: "ok", start: async (_services, routes) => {
        routes.get("/now", (c) => c.text("now"));
        later = () => routes.get("/later", (c) => c.text("later"));
      } },
    ], { log: vi.fn() });
    expect(await (await app.request("/now")).text()).toBe("now");
    expect(() => later?.()).toThrow(/after startup/i);
    expect((await app.request("/later")).status).toBe(404);
  });
});

describe("Studio v2 built-in ports", () => {
  // Detects: modules unable to send product analytics because only server.ts owns the tracker.
  it("provides gateway.productAnalytics from the context before modules start", async () => {
    const captureProductEvent = vi.fn();
    let sent = false;
    await runStudioV2Modules({ captureProductEvent } as never, [
      { id: "m", start: async (m) => {
        m.ports.get(defineStudioV2Port<{ capture(event: string, props: Record<string, string | number | boolean>): void }>("gateway.productAnalytics"))
          ?.capture("agents_spawned", { count: 1 });
        sent = true;
      } },
    ], { log: vi.fn() });
    expect(sent).toBe(true);
    expect(captureProductEvent).toHaveBeenCalledWith("agents_spawned", { count: 1 });
  });
});
