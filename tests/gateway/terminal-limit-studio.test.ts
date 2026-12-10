// Detects: the limit producer polling (and reading screens) with the screen-detection
// switch off, or never reaching a pool module that starts after it.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioV2ModuleContext } from "../../packages/gateway/src/server/studio-v2-startup.js";
import { STUDIO_V2_MODULES } from "../../packages/gateway/src/server/studio-v2-startup.js";
import { startTerminalLimitsStudio } from "../../packages/gateway/src/terminal-agent/limit-studio.js";

const KEY = "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const facts = {
  observedAtMs: 1,
  limit: {
    agent: "codex" as const, window: "unknown" as const, resetsAt: null, line: "You’ve hit your usage limit.",
    episodeId: "0f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f", observedAtMs: 1_796_900_000_000,
  },
};

function context(env: Record<string, string>, port: { get: () => unknown }) {
  const agentFacts = vi.fn(async () => ({ entries: new Map([[KEY, facts]]), fresh: true }));
  const ctx = { env, terminalAgents: { status: { agentFacts } }, ports: port } as unknown as StudioV2ModuleContext;
  return { ctx, agentFacts };
}

afterEach(() => { vi.useRealTimers(); });

describe("terminal limits studio module", () => {
  it("is one composer entry", () => {
    expect(STUDIO_V2_MODULES.filter((module) => module.id === "herdr-parity-terminal-limits")).toHaveLength(1);
  });

  it("does nothing with MATRIX_TERMINAL_SCREEN_DETECTION off", async () => {
    vi.useFakeTimers();
    const { ctx, agentFacts } = context({}, { get: () => null });
    const handle = await startTerminalLimitsStudio(ctx);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(agentFacts).not.toHaveBeenCalled();
    await handle.close?.();
  });

  it("ticks every 15 s and finds the pool port once it is provided", async () => {
    vi.useFakeTimers();
    const onLimitSignal = vi.fn(async () => ({}));
    let provided: { onLimitSignal: typeof onLimitSignal } | null = null;
    const { ctx, agentFacts } = context({ MATRIX_TERMINAL_SCREEN_DETECTION: "1" }, { get: () => provided });
    const handle = await startTerminalLimitsStudio(ctx);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(agentFacts).toHaveBeenCalledTimes(1);
    provided = { onLimitSignal };
    await vi.advanceTimersByTimeAsync(15_000);
    expect(onLimitSignal).toHaveBeenCalledWith(expect.objectContaining({ sessionRef: `terminal:${KEY}`, harness: "codex", memberId: null, model: "unknown" }));
    await handle.close?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(agentFacts).toHaveBeenCalledTimes(2);
  });
});
