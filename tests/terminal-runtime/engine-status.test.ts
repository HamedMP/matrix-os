import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalEngineStatusSchema } from "@matrix-os/contracts/terminal-engine";
import {
  createEngineStatusReporter,
  herdrHealthFailure,
  resolveTerminalEngine,
} from "../../packages/terminal-runtime/src/engine-status.js";
import {
  ensureHerdrCore,
  HerdrCoreUnavailableError,
} from "../../packages/terminal-runtime/src/herdr-core-service.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

describe("resolveTerminalEngine", () => {
  it("defaults to zellij until the flip; MATRIX_TERMINAL_ENGINE selects herdr", () => {
    expect(resolveTerminalEngine({})).toBe("zellij");
    expect(resolveTerminalEngine({ MATRIX_TERMINAL_ENGINE: "herdr" })).toBe("herdr");
    expect(resolveTerminalEngine({ MATRIX_TERMINAL_ENGINE: " Zellij " })).toBe("zellij");
  });

  it("keeps the default for an unknown engine", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(resolveTerminalEngine({ MATRIX_TERMINAL_ENGINE: "tmux" })).toBe("zellij");
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("engine status reporter", () => {
  it("reports a fixed reason code when the core is unavailable, never an error message", async () => {
    const reporter = createEngineStatusReporter({
      engine: "zellij",
      probe: async () => { throw new HerdrCoreUnavailableError("not_installed"); },
      now: () => Date.parse("2026-12-08T01:00:00.000Z"),
    });
    await expect(reporter.status()).resolves.toEqual({
      engine: "zellij",
      herdr: { ready: false, reason: "not_installed" },
      observedAt: "2026-12-08T01:00:00.000Z",
    });
  });

  it("maps an unexpected probe error to unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const reporter = createEngineStatusReporter({ engine: "herdr", probe: async () => { throw new Error("/secret/path EACCES"); } });
    const status = await reporter.status();
    expect(status.herdr).toEqual({ ready: false, reason: "unavailable" });
    expect(JSON.stringify(status)).not.toContain("secret");
    warn.mockRestore();
  });

  it("shares one probe between concurrent readers and caches it briefly", async () => {
    let clock = 0;
    const probe = vi.fn(async () => ({ socketPath: "/x.sock", version: "0.1.23", managed: true }));
    const reporter = createEngineStatusReporter({ engine: "zellij", probe, now: () => clock });
    await Promise.all([reporter.status(), reporter.status(), reporter.status()]);
    expect(probe).toHaveBeenCalledTimes(1);
    clock = 1_000;
    await reporter.status();
    expect(probe).toHaveBeenCalledTimes(1);
    clock = 5_000;
    await reporter.status();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  // Detects (Codex review of stack #4094, round 2, P1-2): saved tabs whose terminals
  // were gone after a core restart only produced a log, so an update's health check
  // accepted the bundle. The count is in the status and fails the herdr health check.
  it("reports terminals lost across a core restart, and the herdr health check fails on them", async () => {
    let lost = 0;
    let clock = 0;
    const reporter = createEngineStatusReporter({
      engine: "herdr", now: () => clock, lostTerminals: () => lost,
      probe: async () => ({ socketPath: "/x.sock", version: "0.1.23", managed: true }),
    });
    const healthy = await reporter.status();
    expect(healthy.herdr).toEqual({ ready: true, version: "0.1.23", managed: true });
    expect(herdrHealthFailure(healthy)).toBeNull();

    lost = 2;
    clock = 5_000;
    const degraded = await reporter.status();
    expect(TerminalEngineStatusSchema.parse(degraded).herdr).toEqual({ ready: true, version: "0.1.23", managed: true, lostTerminals: 2 });
    expect(herdrHealthFailure(degraded)).toBe("herdr_terminals_lost");
  });

  it("the herdr health check fails on a core left on another version and passes where herdr is not in use", () => {
    const at = { engine: "zellij" as const, observedAt: "2026-12-08T01:00:00.000Z" };
    expect(herdrHealthFailure({ ...at, herdr: { ready: false, reason: "incompatible" } })).toBe("herdr_core_incompatible");
    expect(herdrHealthFailure({ ...at, herdr: { ready: false, reason: "not_installed" } })).toBeNull();
    expect(herdrHealthFailure({ ...at, herdr: { ready: false, reason: "not_running" } })).toBeNull();
    // A runtime that predates herdr-core answers null.
    expect(herdrHealthFailure(null)).toBeNull();
  });
});

const { hc, skip } = realHcOrSkip();
const cores: ScratchCore[] = [];
afterEach(async () => { await Promise.all(cores.splice(0).map((core) => core.dispose())); });

describe.skipIf(skip)("engine status against a real core", () => {
  it("reports engine zellij with herdr-core ready at the pinned version", async () => {
    const core = await createScratchCore(hc!);
    cores.push(core);
    await core.start();
    const reporter = createEngineStatusReporter({
      engine: "zellij",
      probe: () => ensureHerdrCore({
        socketPath: core.socketPath,
        mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
      }),
    });
    const status = TerminalEngineStatusSchema.parse(await reporter.status());
    expect(status).toMatchObject({ engine: "zellij", herdr: { ready: true, version: PINNED_HC_VERSION, managed: true } });
  }, 30_000);
});
