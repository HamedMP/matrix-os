import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { combineQuiesceWork, createQuiesceController, quiesceWriteGate, registerSupervisorRoutes, type QuiesceWork } from "../../packages/gateway/src/local-profile/quiesce.js";

/** A virtual clock: sleep advances time instantly, so a 5-minute wait runs in microseconds. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

function work(counts: Array<number | Error>, interrupted = 0): QuiesceWork & { interrupt: ReturnType<typeof vi.fn> } {
  let index = 0;
  return {
    active: vi.fn(async () => {
      const value = counts[Math.min(index, counts.length - 1)]!;
      index += 1;
      if (value instanceof Error) throw value;
      return value;
    }),
    interrupt: vi.fn(async () => interrupted),
  };
}

// Spec 2800 handover step 1 and linking stage (r2): quiesce refuses new owner writes and runs, waits for gateway-owned
// work up to the caller's limit, then reports or interrupts with recovery. Faults: claiming quiesced while work is
// still active or unknown, interrupting without being asked, writes accepted while quiescing, or no way back.
describe("createQuiesceController", () => {
  it("is quiesced at once when nothing is running, and refuses writes until resumed", async () => {
    const quiesce = createQuiesceController({ work: work([0]), ...clock() });
    expect(quiesce.state()).toBe("ready");
    expect(await quiesce.quiesce({ reason: "handover", waitMs: 300_000, onTimeout: "report" })).toEqual({ state: "quiesced", interrupted: 0 });
    expect(quiesce.state()).toBe("quiescing");
    quiesce.resume();
    expect(quiesce.state()).toBe("ready");
  });

  it("waits for running work to finish within the limit, without interrupting it", async () => {
    const running = work([2, 2, 1, 0]);
    const quiesce = createQuiesceController({ work: running, ...clock() });
    expect(await quiesce.quiesce({ reason: "link", waitMs: 300_000, onTimeout: "interrupt" })).toEqual({ state: "quiesced", interrupted: 0 });
    expect(running.interrupt).not.toHaveBeenCalled();
  });

  it("reports what is still running at the limit, and stays quiescing so the caller can decide", async () => {
    const running = work([3]);
    const quiesce = createQuiesceController({ work: running, ...clock() });
    expect(await quiesce.quiesce({ reason: "link", waitMs: 1_000, onTimeout: "report" })).toEqual({ state: "busy", active: 3 });
    expect(running.interrupt).not.toHaveBeenCalled();
    expect(quiesce.state()).toBe("quiescing");
  });

  it("interrupts what is still running at the limit when asked, then is quiesced", async () => {
    const running = work([2, 2, 2, 2, 2, 0], 2);
    const quiesce = createQuiesceController({ work: running, ...clock() });
    expect(await quiesce.quiesce({ reason: "handover", waitMs: 1_000, onTimeout: "interrupt" })).toEqual({ state: "quiesced", interrupted: 2 });
    expect(running.interrupt).toHaveBeenCalledWith("handover");
  });

  it("never claims quiesced while the running work can't be counted", async () => {
    const unknown = work([new Error("db down")]);
    const quiesce = createQuiesceController({ work: unknown, ...clock() });
    expect(await quiesce.quiesce({ reason: "restart", waitMs: 1_000, onTimeout: "report" })).toEqual({ state: "busy", active: null });
    await expect(createQuiesceController({ work: work([new Error("db down")]), ...clock() })
      .quiesce({ reason: "restart", waitMs: 1_000, onTimeout: "interrupt" })).rejects.toThrow();
  });

  it("a resume during the wait ends it as resumed", async () => {
    const c = clock();
    let quiesce: ReturnType<typeof createQuiesceController> | null = null;
    const running: QuiesceWork = { active: async () => { if (c.now() >= 500) quiesce?.resume(); return 1; }, interrupt: vi.fn(async () => 0) };
    quiesce = createQuiesceController({ work: running, ...c });
    expect(await quiesce.quiesce({ reason: "handover", waitMs: 300_000, onTimeout: "interrupt" })).toEqual({ state: "resumed" });
    expect(running.interrupt).not.toHaveBeenCalled();
    expect(quiesce.state()).toBe("ready");
  });
});

function app(options: { supervisor?: boolean; counts?: number[] } = {}) {
  const quiesce = createQuiesceController({ work: work(options.counts ?? [0]), ...clock() });
  const routes = new Hono();
  routes.use("*", quiesceWriteGate(quiesce));
  registerSupervisorRoutes(routes, { quiesce, isSupervisor: () => options.supervisor ?? true });
  routes.post("/api/projects", (c) => c.json({ ok: true }, 201));
  routes.get("/api/projects", (c) => c.json({ ok: true }));
  routes.get("/health", (c) => c.json({ state: "ready" }));
  const post = (path: string, body?: unknown, headers: Record<string, string> = {}) => routes.request(path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  return { routes, quiesce, post };
}

// The private-socket wire shape matrix-node builds to. Faults: a non-supervisor quiescing the computer, a malformed
// or oversized body accepted, writes passing the gate while quiescing, reads or health blocked, no resume.
describe("supervisor routes", () => {
  it("POST /supervisor/quiesce answers the controller's result; reads and health keep working; writes get 503 quiescing", async () => {
    const { routes, post } = app();
    const answer = await post("/supervisor/quiesce", { reason: "handover", waitMs: 300000, onTimeout: "report" });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(await answer.json()).toEqual({ state: "quiesced", interrupted: 0 });
    const write = await post("/api/projects", {});
    expect(write.status).toBe(503);
    expect(write.headers.get("retry-after")).toBe("5");
    expect(await write.json()).toEqual({ error: { code: "quiescing", message: "This computer is pausing. Try again in a moment." } });
    expect((await routes.request("/api/projects")).status).toBe(200);
    expect((await routes.request("/health")).status).toBe(200);
  });

  it("POST /supervisor/resume accepts writes again", async () => {
    const { post } = app();
    await post("/supervisor/quiesce", { reason: "handover", waitMs: 0, onTimeout: "report" });
    const resumed = await post("/supervisor/resume", {});
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toEqual({ state: "ready" });
    expect((await post("/api/projects", {})).status).toBe(201);
  });

  it("refuses anyone but the supervisor, and a malformed or oversized body", async () => {
    expect((await app({ supervisor: false }).post("/supervisor/quiesce", { reason: "handover", waitMs: 0, onTimeout: "report" })).status).toBe(401);
    expect((await app({ supervisor: false }).post("/supervisor/resume", {})).status).toBe(401);
    const { post, quiesce } = app();
    for (const body of [
      { reason: "handover", waitMs: 300001, onTimeout: "report" },
      { reason: "nap", waitMs: 0, onTimeout: "report" },
      { reason: "handover", waitMs: 0, onTimeout: "report", extra: 1 },
      { reason: "handover", waitMs: -1, onTimeout: "report" },
      "not json",
      { reason: "handover", waitMs: 0, onTimeout: "report", pad: "x".repeat(2000) },
    ]) {
      const answer = await post("/supervisor/quiesce", body);
      expect([400, 413]).toContain(answer.status);
    }
    expect(quiesce.state()).toBe("ready");
  });
});

// Fault: one subsystem that can't be counted hidden by the others' zero, or an interruption skipping a source.
describe("combineQuiesceWork", () => {
  it("sums sources, is unknown when any can't be counted, and interrupts every source", async () => {
    const a = work([1], 1);
    const b = work([2], 2);
    const both = combineQuiesceWork([a, b]);
    expect(await both.active()).toBe(3);
    expect(await both.interrupt("handover")).toBe(3);
    expect(a.interrupt).toHaveBeenCalledWith("handover");
    expect(b.interrupt).toHaveBeenCalledWith("handover");
    await expect(combineQuiesceWork([work([0]), work([new Error("down")])]).active()).rejects.toThrow();
  });
});
