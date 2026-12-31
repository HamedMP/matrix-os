import { describe, expect, it, vi } from "vitest";
import { createProviderDriverInventoryReader } from "../../packages/gateway/src/ai-providers/provider-driver-inventory.js";

describe("provider settings driver inventory", () => {
  it("maps the existing runtime and executable probes into the six real harness drivers", async () => {
    const detectAgentInstallations = vi.fn(async () => ({
      agents: [
        { id: "claude", command: "claude", displayName: "Claude", installState: "installed", installed: true, authState: "ok", workspaceCompatibility: "not_applicable", version: "2.1.251", errorCode: null },
        { id: "codex", command: "codex", displayName: "Codex", installState: "installed", installed: true, authState: "required", workspaceCompatibility: "compatible", version: "0.147.0", errorCode: null },
        { id: "opencode", command: "opencode", displayName: "OpenCode", installState: "missing", installed: false, authState: "unknown", workspaceCompatibility: "not_applicable", errorCode: null },
        { id: "pi", command: "pi", displayName: "Pi", installState: "unknown", installed: null, authState: "unknown", workspaceCompatibility: "not_applicable", errorCode: null },
      ],
    }));
    const runtimeSource = vi.fn(async () => ({
      runtime: {
        selected: "hermes" as const,
        transition: null,
        options: [
          { id: "hermes" as const, displayName: "Hermes", installState: "installed" as const, health: "healthy" as const, selectionState: "active" as const, configured: true, capabilities: ["provider_catalog" as const, "model_selection" as const] },
          { id: "openclaw" as const, displayName: "OpenClaw", installState: "missing" as const, health: "stopped" as const, selectionState: "action_required" as const, configured: false, capabilities: ["install" as const], setupAction: "install" as const },
        ],
      },
      providers: [],
      messaging: { runtime: "hermes" as const, provider: "anthropic", model: "claude-sonnet-5", configured: true },
    }));
    const read = createProviderDriverInventoryReader({ detectAgentInstallations, runtimeSource });
    const drivers = await read(AbortSignal.timeout(1_000));

    expect(drivers.map((driver) => driver.id)).toEqual([
      "hermes", "openclaw", "claude_code", "codex", "opencode", "pi",
    ]);
    expect(drivers).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "hermes", installState: "installed", health: "ready" }),
      expect.objectContaining({ id: "openclaw", installState: "missing", setupActions: ["install"] }),
      expect.objectContaining({ id: "claude_code", installState: "installed", health: "ready", setupActions: [] }),
      expect.objectContaining({ id: "codex", installState: "installed", health: "stopped", setupActions: ["connect_account", "open_terminal"] }),
      expect.objectContaining({ id: "opencode", installState: "missing", setupActions: ["install"] }),
    ]));
  });

  describe("Antigravity probe", () => {
    const emptyRuntime = vi.fn(async () => ({
      runtime: { selected: "hermes" as const, transition: null, options: [] },
      providers: [],
      messaging: { runtime: "hermes" as const, provider: "anthropic", model: "claude-sonnet-5", configured: true },
    }));
    const noAgents = vi.fn(async () => ({ agents: [] }));
    const ready = { state: "ready" as const, models: [{ id: "antigravity:gemini-4-neon-high", displayName: "Gemini 4 Neon (High)" }],
      defaultModelId: "antigravity:gemini-4-neon-high", checkedAt: "2026-12-07T10:00:00.000Z", staleAfter: "2026-12-07T10:01:00.000Z" };

    it.each([
      [ready, { installState: "installed", health: "ready", setupActions: [] }],
      [{ state: "signed_out" as const }, { installState: "installed", health: "stopped", setupActions: ["connect_account"] }],
      [{ state: "unavailable" as const, reason: "timeout" as const }, { installState: "installed", health: "unavailable", setupActions: ["retry"] }],
      [{ state: "missing" as const }, { installState: "missing", health: "stopped", setupActions: ["install"] }],
    ])("maps probe %o to the antigravity driver", async (result, expected) => {
      const read = createProviderDriverInventoryReader({ detectAgentInstallations: noAgents, runtimeSource: emptyRuntime,
        antigravityProbe: async () => result });
      const drivers = await read(AbortSignal.timeout(1_000));
      expect(drivers).toEqual([{ id: "antigravity", displayName: "Antigravity", kind: "cli",
        capabilities: ["tools", "resume", "reasoning", "cancellation"], ...expected }]);
    });

    it("forwards a Settings refresh to the probe so the driver and catalog share one fresh verdict", async () => {
      const probe = vi.fn(async () => ready);
      const read = createProviderDriverInventoryReader({ detectAgentInstallations: noAgents, runtimeSource: emptyRuntime, antigravityProbe: probe });
      await read(AbortSignal.timeout(1_000), { refresh: true });
      await read(AbortSignal.timeout(1_000));
      expect(probe.mock.calls).toEqual([[{ refresh: true }], [{ refresh: false }]]);
    });

    it("keeps every other driver when the probe outlives its budget", async () => {
      vi.useFakeTimers();
      try {
        const read = createProviderDriverInventoryReader({
          detectAgentInstallations: vi.fn(async () => ({ agents: [
            { id: "pi" as const, command: "pi", displayName: "Pi", installState: "installed" as const, installed: true, authState: "unknown" as const, workspaceCompatibility: "not_applicable" as const, errorCode: null },
          ] })),
          runtimeSource: emptyRuntime,
          antigravityProbe: () => new Promise(() => undefined),
        });
        const pending = read(AbortSignal.timeout(60_000));
        await vi.advanceTimersByTimeAsync(5_000);
        const drivers = await pending;
        expect(drivers.map(driver => driver.id)).toEqual(["pi", "antigravity"]);
        expect(drivers[1]).toMatchObject({ installState: "unknown", health: "unknown", setupActions: ["retry"] });
      } finally { vi.useRealTimers(); }
    });
  });

  it("verifies both canonical inventory dependencies at registration time", () => {
    expect(() => createProviderDriverInventoryReader({
      detectAgentInstallations: undefined as never,
      runtimeSource: vi.fn(),
    })).toThrow("Agent installation inventory is required");
    expect(() => createProviderDriverInventoryReader({
      detectAgentInstallations: vi.fn(),
      runtimeSource: undefined as never,
    })).toThrow("Agent runtime inventory is required");
  });
});
