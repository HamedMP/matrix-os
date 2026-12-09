// Herdr-style presence for Studio terminals: the agent, its status and what it is doing, for This Mac (herdr-core
// facts) and the current computer (sessions). Faults detected: a plain shell shown as an agent, local and remote
// sources crossed, a finished agent still spinning.
import { describe, expect, it } from "vitest";
import { presenceBadge, terminalPresence } from "@desktop/renderer/src/features/studio/terminal-presence";

const facts = [{ id: "t3", title: "fix-ci", status: "working", statusMessage: "Running tests", statusAt: 1, turn: 2, seenTurn: 1, finished: false, agent: "claude", program: "claude" }] as never[];

describe("terminalPresence", () => {
  it("reads This Mac terminals from herdr-core facts", () => {
    expect(terminalPresence("local:t3", [], facts)).toEqual({ agent: "claude", status: "working", activity: "Running tests" });
  });

  it("lists the terminals its agents started (Herdr children) with their status", () => {
    const withChild = [...facts, { id: "t9", title: "tests", status: "done", statusAt: 1, turn: 1, seenTurn: 1, finished: false, parent: "t3" }] as never[];
    expect(terminalPresence("local:t3", [], withChild)?.children).toEqual([{ id: "t9", title: "tests", status: "done" }]);
    expect(terminalPresence("local:t3", [], facts)?.children).toBeUndefined();
  });

  it("reads current-computer terminals from sessions, with no agent claim for a plain shell", () => {
    const sessions = [
      { name: "tws_a:tt_1", agent: "codex", agentVisualStatus: "waiting", lastAction: "Approve rm -rf dist?" },
      { name: "tws_a:tt_2", visualStatus: "idle" },
    ] as never[];
    expect(terminalPresence("tws_a:tt_1", sessions, [])).toEqual({ agent: "codex", status: "needs-you", activity: "Approve rm -rf dist?" });
    expect(terminalPresence("tws_a:tt_2", sessions, [])).toEqual({ agent: null, status: "idle", activity: null });
    expect(terminalPresence("tws_a:missing", sessions, [])).toBeNull();
  });

  it("maps status to the tab badge", () => {
    expect(["working", "needs-you", "done", "idle", "failed"].map((s) => presenceBadge(s as never))).toEqual(["working", "needs-you", "done", "none", "none"]);
  });
});
