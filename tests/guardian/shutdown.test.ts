import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runShutdown, type ShutdownDeps } from "../../packages/guardian/src/shutdown.js";
import { createTriageQueue } from "../../packages/guardian/src/queue.js";
import type { GuardianSignal } from "../../packages/guardian/src/signals.js";

const SERVER_SIGNAL: GuardianSignal = {
  source: "stall", trust: "server", clerkUserId: "user_a", errorClass: "stall:provisioning", severity: "warning",
  at: "2026-12-03T12:00:00.000Z", evidence: [],
};

function harness(closeServer: ShutdownDeps["closeServer"]) {
  const events: { name: string; at: number }[] = [];
  const start = Date.now();
  const mark = (name: string) => events.push({ name, at: Date.now() - start });
  // A handler that never resolves.
  const triage = createTriageQueue({ recentSignals: () => [], handler: () => new Promise<void>(() => undefined) });
  triage.enqueue(SERVER_SIGNAL);
  const deps: ShutdownDeps = {
    stopLoops: () => mark("loops"),
    drainTriage: ms => triage.stop(ms),
    closeServer,
    closeAllConnections: () => mark("closeAll"),
    destroyDb: async () => { mark("destroyDb"); return true; },
    exit: code => mark(`exit:${code}`),
  };
  return { deps, events };
}

describe("runShutdown (R19: whole shutdown fits in 10 s)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("destroys the pool within the budget when a triage handler never resolves", async () => {
    const { deps, events } = harness(cb => cb());
    runShutdown(deps);
    await vi.advanceTimersByTimeAsync(10_000);
    const destroy = events.find(e => e.name === "destroyDb");
    expect(destroy).toBeDefined();
    expect(destroy!.at).toBeLessThanOrEqual(7_000);
    expect(events.filter(e => e.name.startsWith("exit:"))).toEqual([{ name: "exit:0", at: destroy!.at }]);
  });

  it("forces connections closed and still destroys the pool when the http server hangs", async () => {
    const { deps, events } = harness(() => undefined);
    runShutdown(deps);
    await vi.advanceTimersByTimeAsync(10_000);
    const names = events.map(e => e.name);
    expect(names).toEqual(["loops", "closeAll", "destroyDb", "exit:1"]);
    expect(events.at(-1)!.at).toBeLessThan(10_000);
  });

  it("exits before the budget ends even if destroying the pool hangs", async () => {
    const { deps, events } = harness(cb => cb());
    deps.destroyDb = () => new Promise<boolean>(() => undefined);
    runShutdown(deps);
    await vi.advanceTimersByTimeAsync(10_000);
    const exits = events.filter(e => e.name.startsWith("exit:"));
    expect(exits).toHaveLength(1);
    expect(exits[0]).toMatchObject({ name: "exit:1" });
    expect(exits[0]!.at).toBeLessThan(10_000);
  });
});
