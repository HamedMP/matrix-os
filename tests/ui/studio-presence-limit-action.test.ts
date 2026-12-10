// Detects: a terminal agent at a usage limit offering no way to another account, the
// action showing for other needs-you reasons, or opening the pool for the wrong harness
// (launch decision: 'Choose another account' opens Settings › Account pool, no relaunch).
import { describe, expect, it } from "vitest";
import { resolveTerminalAgentStatus } from "../../packages/contracts/src/terminal-agent-status.js";
import { presenceFromAgentStatus, presenceLimitAction } from "../../packages/ui/src/studio/model/terminal-presence.js";

const NOW = 1_796_900_000_000;
const limit = {
  agent: "claude" as const, window: "week" as const, resetsAt: "2026-12-15T01:00:00.000Z",
  line: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)",
  episodeId: "0f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f", observedAtMs: NOW,
};

describe("presenceLimitAction", () => {
  it("offers 'Choose another account' for the agent's pool harness at a usage limit", () => {
    const claude = presenceFromAgentStatus(resolveTerminalAgentStatus({
      foreground: { name: "claude", pid: 1 }, limit, observedAtMs: NOW,
    }, { nowMs: NOW }));
    expect(claude).toMatchObject({ status: "needs-you", kind: "limit", limit: { window: "week", resetsAt: "2026-12-15T01:00:00.000Z" } });
    expect(presenceLimitAction(claude)).toEqual({ label: "Choose another account", harness: "claude" });
    expect(presenceLimitAction({ agent: "codex", status: "needs-you", kind: "limit", activity: null })).toEqual({ label: "Choose another account", harness: "codex" });
  });

  it("offers nothing for other needs-you reasons, a running agent, or an agent outside the pool", () => {
    expect(presenceLimitAction({ agent: "claude", status: "needs-you", kind: "permission", activity: null })).toBeNull();
    expect(presenceLimitAction({ agent: "claude", status: "working", kind: "limit", activity: null })).toBeNull();
    expect(presenceLimitAction({ agent: "gemini", status: "needs-you", kind: "limit", activity: null })).toBeNull();
    expect(presenceLimitAction({ agent: null, status: "needs-you", kind: "limit", activity: null })).toBeNull();
    expect(presenceLimitAction(null)).toBeNull();
  });
});
