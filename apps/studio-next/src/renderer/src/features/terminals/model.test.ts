import { describe, expect, it } from "vitest";
import { agentOf, ago, applyFrame, displayPath, EventsFrameSchema, factsKey, isBusy, metaOf, statusOf, titleOf, type TerminalFacts } from "./model";

const W = `tws_${"a".repeat(32)}`;
const T1 = `tt_${"1".repeat(32)}`;
const T2 = `tt_${"2".repeat(32)}`;
const now = () => "2026-12-09T12:00:00.000Z";
const snapshot = EventsFrameSchema.parse({
  type: "snapshot", seq: 1, tabs: [
    { ref: { workspaceId: W, tabId: T1 }, name: "fix-ci", cwd: "projects", state: "live", agentStatus: "working", statusAt: "2026-12-09T11:58:00.000Z" },
    { ref: { workspaceId: W, tabId: T2 }, name: "dev server", cwd: "projects", state: "live" },
  ],
});

describe("terminal facts", () => {
  it("replaces one computer's facts on a snapshot and keeps the others", () => {
    const other = { [factsKey("mac", W, T1)]: { key: factsKey("mac", W, T1) } as TerminalFacts };
    const next = applyFrame(other, "primary", snapshot, now);
    expect(Object.keys(next)).toHaveLength(3);
    expect(next[factsKey("primary", W, T1)]).toMatchObject({ name: "fix-ci", agentStatus: "working", changedAt: "2026-12-09T11:58:00.000Z" });
  });

  it("applies status, title, finish, attention and removal events", () => {
    let facts = applyFrame({}, "primary", snapshot, now);
    const ev = (event: unknown) => EventsFrameSchema.parse({ type: "event", seq: 2, event });
    facts = applyFrame(facts, "primary", ev({ kind: "status", ref: { workspaceId: W, tabId: T1 }, status: "blocked" }), now);
    expect(statusOf(facts[factsKey("primary", W, T1)])).toBe("needs-you");
    facts = applyFrame(facts, "primary", ev({ kind: "title", ref: { workspaceId: W, tabId: T2 }, name: "api" }), now);
    expect(facts[factsKey("primary", W, T2)]!.name).toBe("api");
    facts = applyFrame(facts, "primary", ev({ kind: "finished", ref: { workspaceId: W, tabId: T2 }, exitCode: 1 }), now);
    expect(metaOf(facts[factsKey("primary", W, T2)]!)).toEqual({ text: "exit 1", tone: "failed" });
    facts = applyFrame(facts, "primary", ev({ kind: "status", ref: { workspaceId: W, tabId: T1 }, status: "done" }), now);
    facts = applyFrame(facts, "primary", EventsFrameSchema.parse({ type: "attention", seq: 3, tabs: { [`${W}:${T1}`]: { doneAt: "2026-12-09T11:59:00.000Z", seen: false } } }), now);
    expect(statusOf(facts[factsKey("primary", W, T1)])).toBe("done");
    facts = applyFrame(facts, "primary", EventsFrameSchema.parse({ type: "attention", seq: 4, tabs: { [`${W}:${T1}`]: { doneAt: "2026-12-09T11:59:00.000Z", seen: true } } }), now);
    expect(statusOf(facts[factsKey("primary", W, T1)])).toBe("idle");
    facts = applyFrame(facts, "primary", ev({ kind: "removed", ref: { workspaceId: W, tabId: T2 } }), now);
    expect(facts[factsKey("primary", W, T2)]).toBeUndefined();
  });

  it("rejects frames that break the contract", () => {
    expect(EventsFrameSchema.safeParse({ type: "event", seq: 1, event: { kind: "title", ref: { workspaceId: "../x", tabId: T1 }, name: "x" } }).success).toBe(false);
  });

  it("asks before ending only while a program is busy", () => {
    const facts = applyFrame({}, "primary", snapshot, now);
    expect(isBusy(facts[factsKey("primary", W, T1)])).toBe(true);
    expect(isBusy(facts[factsKey("primary", W, T2)])).toBe(false);
  });

  it("names agents and formats metas and paths", () => {
    expect(agentOf({ name: "fix-ci · claude" })).toBe("claude");
    expect(agentOf({ name: "warm-tide", agent: "codex" })).toBe("codex");
    expect(agentOf({ name: "tests" })).toBe("shell");
    expect(titleOf({ name: "fix-ci", agent: "claude" } as TerminalFacts)).toBe("fix-ci · claude");
    expect(ago("2026-12-09T11:58:00.000Z", Date.parse("2026-12-09T12:00:00.000Z"))).toBe("2m");
    expect(ago("2026-12-09T09:00:00.000Z", Date.parse("2026-12-09T12:00:00.000Z"))).toBe("3h");
    expect(displayPath("projects")).toBe("~/projects");
    expect(displayPath("/home/matrix/repo")).toBe("~/repo");
  });
});
