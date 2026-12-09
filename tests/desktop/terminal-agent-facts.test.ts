import { describe, expect, it } from "vitest";
import { localFactAgentStatus } from "../../desktop/src/renderer/src/features/studio/terminal-agent-facts.js";
import type { LocalTerminalFact } from "../../desktop/src/shared/local-terminals.js";

const NOW = 1_794_769_100_000;
const fact = (overrides: Partial<LocalTerminalFact>): LocalTerminalFact => ({
  id: "t3", title: "Fix CI", status: null, statusAt: null, turn: 0, seenTurn: null, finished: false, ...overrides,
});

describe("localFactAgentStatus (This Mac / SSH terminals through the one resolver)", () => {
  it("a Claude done report on an unseen turn is done, then idle once seen", () => {
    const unseen = localFactAgentStatus(fact({ status: "done", agent: "claude", statusAt: NOW - 3_000, turn: 33, seenTurn: 32, program: "claude", folder: "…/matrix-os/app" }), { nowMs: NOW, observedAtMs: NOW });
    expect(unseen).toMatchObject({ agent: "claude", status: "done", source: "osc7501", program: { name: "claude", pid: null }, cwd: "…/matrix-os/app" });
    expect(localFactAgentStatus(fact({ status: "done", agent: "claude", turn: 33, seenTurn: 33 }), { nowMs: NOW, observedAtMs: NOW }).status).toBe("idle");
  });

  it("blocked is needs-you with the program's message as activity", () => {
    expect(localFactAgentStatus(fact({ status: "blocked", statusMessage: "Run tests?", agent: "codex" }), { nowMs: NOW, observedAtMs: NOW }))
      .toMatchObject({ status: "needs-you", activity: "Run tests?", agent: "codex" });
  });

  it("an agent in front that has not reported is named but idle; a plain shell has no program", () => {
    expect(localFactAgentStatus(fact({ program: "codex" }), { nowMs: NOW, observedAtMs: NOW })).toMatchObject({ agent: "codex", status: "idle", source: "process" });
    expect(localFactAgentStatus(fact({ program: "zsh" }), { nowMs: NOW, observedAtMs: NOW })).toMatchObject({ agent: null, program: null });
  });

  it("an ended terminal is done until seen", () => {
    expect(localFactAgentStatus(fact({ finished: true, status: null }), { nowMs: NOW, observedAtMs: NOW }).status).toBe("done");
    expect(localFactAgentStatus(fact({ finished: true, finishedSeen: true }), { nowMs: NOW, observedAtMs: NOW }).status).toBe("idle");
  });
});
