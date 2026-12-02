import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRunnerFixture, dispatchMessage, type RunnerFixture } from "./runner-fixture.js";

// Fault detected: a stage still preparing or opening its tab at shutdown started a watch after close()
// returned, so the old runner could later nudge, interrupt or end a tab the next runner had reattached.
describe("factory runner: shutdown during a stage start", () => {
  let fx: RunnerFixture;
  beforeEach(async () => { fx = await createRunnerFixture(); });
  afterEach(async () => { await fx.destroy(); });

  it("opens no tab for a stage still preparing its worktree when the runner closes", async () => {
    fx.setAgent(async () => undefined);
    await fx.dispatch(dispatchMessage());
    await fx.runner.close();
    expect(fx.starts).toHaveLength(0);
    // The unfinished row is left for the next start, which fails it retryably (no tab to reattach).
    const next = await fx.restart();
    expect(await next.reconcileOnStart()).toEqual({ reattached: 0, failed: 1 });
    await next.idle();
    expect(fx.events("stg_implement001").at(-1)).toEqual({ kind: "failed", code: "runner_restarted", retryable: true });
  });

  it("hands a tab that opens during shutdown to the next start instead of watching it", async () => {
    let release!: () => void;
    const agentGate = new Promise<void>((resolve) => { release = resolve; });
    fx.setAgent(async () => { await agentGate; });
    let closing: Promise<void> | null = null;
    fx.beforeStart = async () => { closing = fx.runner.close(); };
    const startedAt = Date.now();
    await fx.dispatch(dispatchMessage());
    while (!closing) await new Promise((resolve) => setTimeout(resolve, 5));
    await closing;
    // close() did not wait out its 5s grace for a watch it never saw.
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(fx.starts).toHaveLength(1);
    // The live tab stays for the next start, which reattaches it.
    expect(fx.liveTabs.has("stg_implement001")).toBe(true);
    const next = await fx.restart();
    expect(await next.reconcileOnStart()).toEqual({ reattached: 1, failed: 0 });
    expect(fx.events("stg_implement001").some((event) => event.kind === "failed")).toBe(false);
    release();
    await next.close();
  }, 15_000);
});
