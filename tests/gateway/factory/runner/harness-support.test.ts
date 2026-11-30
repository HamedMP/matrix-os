import { describe, expect, it } from "vitest";
import type { TerminalRef } from "@matrix-os/contracts";
import {
  HARNESS_SPIKE_RESULTS, LOCAL_TEST_HARNESSES, SUPPORTED_FACTORY_HARNESSES, factoryHarnessesFor, harnessPassesSpike, harnessSpikeFailure,
  isFactoryHarnessSupported, isFactoryHarnessVerified,
  supportedHarnessesFrom,
} from "../../../../packages/gateway/src/factory/runner/harness-support.js";
import {
  SPIKE_FIRST_MARKER, SPIKE_TYPED_MARKER, runHarnessSpike, type HarnessSpikePort,
} from "../../../../packages/gateway/src/factory/runner/harness-spike.js";
import type { FactoryTabStatus } from "../../../../packages/gateway/src/factory/runner/terminal-port.js";

const REF: TerminalRef = { workspaceId: "w_main", tabId: "t_1" };

/** A fake harness: a script of (status, screen) steps advanced on every status read, plus reactions to typed text. */
function fakeHarness(behaviour: "queues" | "drops" | "never_idle" | "no_status") {
  let tick = 0;
  let typedAt: number | null = null;
  let stopped = false;
  const port: HarnessSpikePort = {
    async start() { return { ref: REF, firstMessageSent: true }; },
    async status(): Promise<FactoryTabStatus> {
      tick += 1;
      if (behaviour === "no_status") return "unknown";
      if (tick < 3) return "working";
      if (behaviour === "never_idle") return "working";
      if (typedAt !== null && behaviour === "queues" && tick >= 6 && tick < 8) return "working";
      return "idle";
    },
    async screen() {
      const lines: string[] = [];
      if (tick >= 3) lines.push(SPIKE_FIRST_MARKER);
      if (typedAt !== null && behaviour === "queues" && tick >= 7) lines.push(SPIKE_TYPED_MARKER);
      return lines.join("\n");
    },
    async send() { typedAt = tick; },
    async stop() { stopped = true; },
  };
  return { port, stopped: () => stopped };
}

const clock = () => {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
};
describe("harness support", () => {
  it("offers no harness until a live spike recorded a pass", () => {
    expect(Object.values(HARNESS_SPIKE_RESULTS).every((record) => record.verdict !== "supported")).toBe(true);
    expect(SUPPORTED_FACTORY_HARNESSES).toEqual([]);
    expect(isFactoryHarnessSupported("claude")).toBe(false);
  });
  it("treats only `supported` records as supported", () => {
    const supported = supportedHarnessesFrom({
      claude: { verdict: "supported", checkedAt: "2026-11-29", note: "ok" },
      codex: { verdict: "unsupported", note: "dropped typed input" },
      opencode: { verdict: "untested", note: "" },
      pi: { verdict: "untested", note: "" },
    });
    expect(supported).toEqual(["claude"]);
    expect(isFactoryHarnessSupported("claude", supported)).toBe(true);
    expect(isFactoryHarnessSupported("codex", supported)).toBe(false);
    expect(isFactoryHarnessSupported("bash", supported)).toBe(false);
  });
});
describe("harnesses in local test mode", () => {
  // Fault detected: local test mode was blocked on the live spike, or production inherited the local allowance.
  it("adds claude and codex as unverified in local test mode and nothing elsewhere", () => {
    expect(LOCAL_TEST_HARNESSES).toEqual(["claude", "codex"]);
    expect(factoryHarnessesFor({ localMode: true })).toEqual(["claude", "codex"]);
    expect(factoryHarnessesFor({ localMode: false })).toEqual(SUPPORTED_FACTORY_HARNESSES);
    expect(isFactoryHarnessVerified("claude")).toBe(false);
    expect(isFactoryHarnessVerified("claude", ["claude"])).toBe(true);
  });
});
describe("harness spike", () => {
  it("passes a harness that reports working, then idle, and handles a message typed while working", async () => {
    const harness = fakeHarness("queues");
    const observation = await runHarnessSpike({ port: harness.port, harness: "claude", ...clock(), pollMs: 10, phaseTimeoutMs: 1_000 });
    expect(observation).toMatchObject({ started: true, reportedWorking: true, reportedIdle: true, typedWhileWorkingHandled: true, idleAfterTypedMessage: true });
    expect(harnessPassesSpike(observation)).toBe(true);
    expect(harnessSpikeFailure(observation)).toBeNull();
    expect(harness.stopped()).toBe(true);
  });
  // Fault detected: the terminal runtime reports a completed turn as `done`, and a healthy harness failed qualification.
  it("treats a completed turn reported as done like idle", async () => {
    const harness = fakeHarness("queues");
    const port: HarnessSpikePort = {
      ...harness.port,
      async status(ref) { const status = await harness.port.status(ref); return status === "idle" ? "done" : status; },
    };
    const observation = await runHarnessSpike({ port, harness: "claude", ...clock(), pollMs: 10, phaseTimeoutMs: 1_000 });
    expect(harnessPassesSpike(observation)).toBe(true);
  });
  it("fails a harness that drops input typed while working", async () => {
    const observation = await runHarnessSpike({ port: fakeHarness("drops").port, harness: "codex", ...clock(), pollMs: 10, phaseTimeoutMs: 500 });
    expect(observation.reportedIdle).toBe(true);
    expect(observation.typedWhileWorkingHandled).toBe(false);
    expect(harnessPassesSpike(observation)).toBe(false);
    expect(harnessSpikeFailure(observation)).toBe("dropped a message typed while working");
  });
  it("fails a harness that never goes idle or reports no status", async () => {
    const busy = await runHarnessSpike({ port: fakeHarness("never_idle").port, harness: "pi", ...clock(), pollMs: 10, phaseTimeoutMs: 500 });
    expect(harnessSpikeFailure(busy)).toBe("never reported idle after its turn");
    const silent = await runHarnessSpike({ port: fakeHarness("no_status").port, harness: "opencode", ...clock(), pollMs: 10, phaseTimeoutMs: 500 });
    expect(harnessSpikeFailure(silent)).toBe("never reported working");
  });
  it("does not count the typed text itself as handling it", async () => {
    // A screen that echoes the typed task contains the expression, never the computed marker.
    expect("echo $((50+5))spike").not.toContain(SPIKE_TYPED_MARKER);
  });
});
