// Detects: a terminal agent at a usage limit showing Needs you in its header and tab but a
// grey (idle) dot on its sidebar row, because rows read only the 7501 word (#24c, lead).
import { describe, expect, it } from "vitest";
import { mergeTerminalAgentStatus } from "../../packages/ui/src/terminal-agents/shell-status.js";

const key = "tws_0123456789abcdef0123456789abcdef:tt_0123456789abcdef0123456789abcdef";
const base = { ref: { workspaceId: key.split(":")[0]!, tabId: key.split(":")[1]! }, name: "limit-receipt-claude", state: "live" as const };
const limit = {
  agent: "claude" as const, window: "week" as const, resetsAt: "2026-12-15T01:00:00.000Z",
  line: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)",
  episodeId: "0f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f", observedAtMs: 1,
};

describe("mergeTerminalAgentStatus follows the one status model", () => {
  it("shows a terminal agent at a usage limit as Needs you, though its 7501 word is idle", () => {
    const [row] = mergeTerminalAgentStatus([{ name: key }], {
      [key]: { ...base, agentStatus: "idle", agentFacts: { observedAtMs: 1, limit, foreground: { name: "claude", agent: "claude" } } } as never,
    });
    expect(row!.agentVisualStatus).toBe("waiting");
  });

  it("keeps the 7501 word when nothing needs you, and a blocked report is still waiting", () => {
    const [working] = mergeTerminalAgentStatus([{ name: key }], { [key]: { ...base, agentStatus: "working" } as never });
    expect(working!.agentVisualStatus).toBe("running");
    const [blocked] = mergeTerminalAgentStatus([{ name: key }], {
      [key]: { ...base, agentFacts: { observedAtMs: 1, report: { state: "blocked", kind: "permission", app: "claude-code", atMs: 1 } } } as never,
    });
    expect(blocked!.agentVisualStatus).toBe("waiting");
  });
});
