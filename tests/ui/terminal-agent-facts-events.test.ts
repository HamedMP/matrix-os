import { describe, expect, it } from "vitest";
import { EMPTY_TERMINAL_EVENTS_STATE, matchingTerminalSidebarFacts, reduceTerminalEvents, tabAgentStatus } from "../../packages/ui/src/terminal-agents/index.js";

const NOW = 1_794_769_100_000;
const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
const key = `${ref.workspaceId}:${ref.tabId}`;
const tab = { ref, name: "Fix CI", cwd: "projects/app", state: "live" as const };
const facts = {
  report: { state: "blocked", kind: "permission", app: "claude-code", msg: "Run rm?", atMs: NOW - 2_000 },
  foreground: { pid: 9, name: "claude", cwd: "/home/u/projects/app", agent: "claude" },
  turn: 2, seenTurn: 1, observedAtMs: NOW,
};

describe("/ws/terminal/events agent facts (spec 2772 agent-status S1)", () => {
  it("joins sidebar facts by live ref and incarnation and clears them across a stream gap", () => {
    const incarnation = `ti_${"c".repeat(32)}`;
    const sidebar = { incarnation, workspaceTab: { ...ref, tabName: "Actual tab" }, foreground: { name: "node", agent: "codex" } };
    const start = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{ ...tab, sidebar }] });
    expect(matchingTerminalSidebarFacts(start, { ...ref, incarnation })).toEqual(sidebar);
    expect(matchingTerminalSidebarFacts(start, { ...ref, incarnation: `ti_${"d".repeat(32)}` })).toBeUndefined();
    const updated = reduceTerminalEvents(start, { type: "event", seq: 2, event: { kind: "sidebar", ref, facts: {
      ...sidebar, foreground: { name: "bash" },
    } } });
    expect(matchingTerminalSidebarFacts(updated, { ...ref, incarnation })?.foreground).toEqual({ name: "bash" });
    const missed = reduceTerminalEvents(updated, { type: "missed", seq: 3 });
    expect(matchingTerminalSidebarFacts(missed, { ...ref, incarnation })).toBeUndefined();
  });

  it("keeps a snapshot tab's agent facts and resolves them with the one resolver", () => {
    const state = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{ ...tab, agentFacts: facts }] });
    expect(state.tabs[key]?.agentFacts).toEqual(facts);
    expect(tabAgentStatus(state.tabs[key]!, { nowMs: NOW })).toMatchObject({
      agent: "claude", status: "needs-you", kind: "permission", activity: "Run rm?", program: { name: "claude", pid: 9 },
    });
  });

  it("applies an agent event and keeps other facts", () => {
    const start = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [tab] });
    const next = reduceTerminalEvents(start, { type: "event", seq: 2, event: { kind: "agent", ref, facts } });
    expect(next.seq).toBe(2);
    expect(next.tabs[key]).toMatchObject({ name: "Fix CI", agentFacts: facts });
  });

  it("drops malformed agent facts without dropping the tab", () => {
    const state = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{ ...tab, agentFacts: { observedAtMs: NOW, foreground: { name: "x".repeat(500) } } }] });
    expect(state.tabs[key]).toBeUndefined();
    const ok = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [tab] });
    expect(ok.tabs[key]?.agentFacts).toBeUndefined();
  });

  it("keeps live folder metadata separate from launch cwd and clears it when unknown", () => {
    const currentFolder = { cwd: "projects/current", incarnation: `ti_${"c".repeat(32)}`, updatedAt: new Date(NOW).toISOString() };
    const start = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, {
      type: "snapshot", seq: 1, tabs: [{ ...tab, currentFolder }],
    });
    expect(start.tabs[key]).toMatchObject({ cwd: "projects/app", currentFolder });

    const moved = reduceTerminalEvents(start, {
      type: "event", seq: 2, event: { kind: "cwd", ref, currentFolder: { ...currentFolder, cwd: "" } },
    });
    expect(moved.tabs[key]).toMatchObject({ cwd: "projects/app", currentFolder: { cwd: "" } });
    const cleared = reduceTerminalEvents(moved, {
      type: "event", seq: 3, event: { kind: "cwd", ref, currentFolder: null },
    });
    expect(cleared.tabs[key]).toMatchObject({ cwd: "projects/app", currentFolder: null });
    expect(reduceTerminalEvents(moved, { type: "missed", seq: 3 }).tabs[key]?.currentFolder).toBeNull();
  });

  it("falls back to the legacy status word when a gateway sends no agent facts", () => {
    const state = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{ ...tab, agentStatus: "working", statusMessage: "Editing" }] });
    expect(tabAgentStatus(state.tabs[key]!, { nowMs: NOW })).toMatchObject({ status: "working", activity: "Editing", source: "osc7501" });
    const finished = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{ ...tab, state: "finished", exitCode: 2 }] });
    expect(tabAgentStatus(finished.tabs[key]!, { nowMs: NOW }).status).toBe("failed");
  });
});
