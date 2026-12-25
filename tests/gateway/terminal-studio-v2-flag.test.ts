import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defineStudioV2Port,
  runStudioV2Modules,
  STUDIO_V2_MODULES,
  type StudioV2Ports,
} from "../../packages/gateway/src/server/studio-v2-startup.js";
import { createTerminalEngineRoutes } from "../../packages/gateway/src/terminal/engine-routes.js";
import { startTerminalsStudio } from "../../packages/gateway/src/terminal/studio-module.js";
import {
  FEATURE_GATE_PORT,
  studioV2TerminalsEnabled,
} from "../../packages/gateway/src/terminal/studio-v2-flag.js";

// Detects: turning studio_v2 or studio_v2_terminals off in PostHog (WS-2's featureGate port,
// decision D25) not disabling the terminal routes, a throwing or hanging gate failing open,
// and the MATRIX_FLAGS dev stub being used while the real gate is provided.

type Gate = { isEnabled(flag: string): Promise<boolean> };

function portsWith(gate: Gate | null): Pick<StudioV2Ports, "get"> {
  return { get: (port) => (gate && port.id === FEATURE_GATE_PORT.id ? (gate as never) : null) };
}

function gateFor(on: readonly string[]): Gate & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    isEnabled: async (flag) => {
      asked.push(flag);
      return on.includes(flag);
    },
  };
}

const FLAGS_ON = { MATRIX_FLAGS: "studio_v2,studio_v2_terminals" };

describe("studioV2TerminalsEnabled with the WS-2 feature gate port", () => {
  it("uses the same port id and shape as WS-2's public-api.featureGate", () => {
    expect(FEATURE_GATE_PORT.id).toBe("public-api.featureGate");
  });

  it("is on only when the gate turns on both the umbrella and the terminals flag", async () => {
    await expect(studioV2TerminalsEnabled({ ports: portsWith(gateFor(["studio_v2", "studio_v2_terminals"])), env: {} }))
      .resolves.toBe(true);
    await expect(studioV2TerminalsEnabled({ ports: portsWith(gateFor(["studio_v2"])), env: {} })).resolves.toBe(false);
    await expect(studioV2TerminalsEnabled({ ports: portsWith(gateFor(["studio_v2_terminals"])), env: {} })).resolves.toBe(false);
  });

  it("lets PostHog turn the feature off even when MATRIX_FLAGS turns it on", async () => {
    await expect(studioV2TerminalsEnabled({ ports: portsWith(gateFor([])), env: FLAGS_ON })).resolves.toBe(false);
  });

  it("fails closed and logs only an error category when the gate throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const gate: Gate = { isEnabled: async () => { throw new Error("posthog token=secret"); } };
      await expect(studioV2TerminalsEnabled({ ports: portsWith(gate), env: FLAGS_ON })).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
    } finally {
      warn.mockRestore();
    }
  });

  it("fails closed when the gate never answers", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const gate: Gate = { isEnabled: () => new Promise(() => undefined) };
      const pending = studioV2TerminalsEnabled({ ports: portsWith(gate), env: FLAGS_ON, timeoutMs: 1_000 });
      await vi.advanceTimersByTimeAsync(1_001);
      await expect(pending).resolves.toBe(false);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("studioV2TerminalsEnabled without the port (WS-2 not on main)", () => {
  it("falls back to the MATRIX_FLAGS dev stub, which fails closed", async () => {
    await expect(studioV2TerminalsEnabled({ ports: portsWith(null), env: {} })).resolves.toBe(false);
    await expect(studioV2TerminalsEnabled({ ports: null, env: { MATRIX_FLAGS: "studio_v2" } })).resolves.toBe(false);
    await expect(studioV2TerminalsEnabled({ ports: null, env: { MATRIX_FLAGS: "studio_v2, studio_v2_terminals" } }))
      .resolves.toBe(true);
    await expect(studioV2TerminalsEnabled({ ports: null, env: { MATRIX_FLAGS: "all" } })).resolves.toBe(true);
  });
});

describe("ws1-terminals Studio v2 module", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it("is registered in STUDIO_V2_MODULES", () => {
    expect(STUDIO_V2_MODULES.map((module) => module.id)).toContain("ws1-terminals");
  });

  it("reads the gate another module provides, lazily at request time, and gates the engine route", async () => {
    const gate = gateFor(["studio_v2"]);
    const gatePort = defineStudioV2Port<Gate>("public-api.featureGate");
    const started = await runStudioV2Modules({} as never, [
      { id: "ws1-terminals", start: startTerminalsStudio },
      // Provided after WS-1 starts: the flag check must read the port at request time.
      { id: "ws2-public-api", start: async (ctx) => { ctx.ports.provide(gatePort, gate); } },
    ], { log: vi.fn() });
    closers.push(started.close);
    expect(started.started).toEqual(["ws1-terminals", "ws2-public-api"]);

    let touched = false;
    const hono = new Hono();
    hono.route("/api/terminal/engine", createTerminalEngineRoutes({
      runtime: { engineStatus: async () => { touched = true; return null; } },
      getPrincipal: () => ({ userId: "owner", source: "jwt" }) as never,
      terminalOwnerIds: ["owner"],
    }));
    const off = await hono.request("/api/terminal/engine");
    expect(off.status).toBe(503);
    await expect(off.json()).resolves.toEqual({ error: "unavailable" });
    expect(touched).toBe(false);
    expect(gate.asked).toContain("studio_v2_terminals");

    gate.asked.length = 0;
    const onGate = gateFor(["studio_v2", "studio_v2_terminals"]);
    gate.isEnabled = onGate.isEnabled;
    const on = await hono.request("/api/terminal/engine");
    expect(on.status).toBe(200);
    expect(touched).toBe(true);
  });

  it("falls back to the stub after the composer closes", async () => {
    const started = await runStudioV2Modules({} as never, [
      { id: "ws1-terminals", start: startTerminalsStudio },
      { id: "ws2-public-api", start: async (ctx) => { ctx.ports.provide(FEATURE_GATE_PORT, gateFor(["studio_v2", "studio_v2_terminals"])); } },
    ], { log: vi.fn() });
    await expect(studioV2TerminalsEnabled({ env: {} })).resolves.toBe(true);
    await started.close();
    await expect(studioV2TerminalsEnabled({ env: {} })).resolves.toBe(false);
  });
});
