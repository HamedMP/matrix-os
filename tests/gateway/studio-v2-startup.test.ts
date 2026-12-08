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
