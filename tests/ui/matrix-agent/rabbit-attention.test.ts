import { describe, expect, it } from "vitest";
import type { AgentInboxItem, AgentInboxModel } from "../../../packages/ui/src/agent-inbox-model";
import { deriveRabbitAttention, rabbitAriaLabel, sameAttention } from "../../../packages/ui/src/matrix-agent/rabbit-attention";
import { forAll } from "./property";

const NOW = Date.parse("2026-12-08T08:00:00Z");

function item(group: AgentInboxItem["group"], key: string, ageMs = 60_000, extra: Partial<AgentInboxItem> = {}): AgentInboxItem {
  return {
    key, group, pill: group === "needs" ? "Approval" : group === "running" ? "Running" : "Done",
    avatar: "claude", title: key, subline: ["Claude", "matrix-os"], at: new Date(NOW - ageMs).toISOString(), ...extra,
  };
}

function model(items: AgentInboxItem[]): AgentInboxModel {
  const counts = { all: items.length, needs: 0, running: 0, done: 0 };
  for (const entry of items) counts[entry.group] += 1;
  return { items, counts, truncated: false };
}

describe("deriveRabbitAttention", () => {
  it("is idle with no inbox and never reports a zero count as needing you", () => {
    expect(deriveRabbitAttention(null, NOW)).toEqual({ state: "idle", needsCount: 0, runningCount: 0, topNeed: null });
    expect(deriveRabbitAttention(model([]), NOW).state).toBe("idle");
  });

  it("keeps an unanswered approval or question however old it is", () => {
    const attention = deriveRabbitAttention(model([
      item("needs", "overnight", 30 * 60 * 60_000), item("needs", "asked", 40 * 60 * 60_000, { pill: "Question" }),
    ]), NOW);
    expect(attention.state).toBe("needs");
    expect(attention.needsCount).toBe(2);
  });

  it("drops other needs older than 24 hours", () => {
    const attention = deriveRabbitAttention(model([
      item("needs", "fix-ci"), item("needs", "ux-pass", 2 * 60 * 60_000), item("needs", "stale", 25 * 60 * 60_000, { pill: "Needs you" }),
      item("running", "docs-sync"),
    ]), NOW);
    expect(attention.state).toBe("needs");
    expect(attention.needsCount).toBe(2);
    expect(attention.topNeed?.title).toBe("fix-ci");
  });

  it("counts needs the bounded display list left out", () => {
    const items = Array.from({ length: 30 }, (_, index) => item("needs", `n${index}`));
    const attention = deriveRabbitAttention({ items, counts: { all: 45, needs: 45, running: 0, done: 0 }, truncated: true }, NOW);
    expect(attention.needsCount).toBe(45);
  });

  it("is working when agents run and nothing needs you", () => {
    const attention = deriveRabbitAttention(model([item("running", "docs-sync"), item("done", "old")]), NOW);
    expect(attention).toMatchObject({ state: "working", needsCount: 0, runningCount: 1, topNeed: null });
  });

  it("names the newest need as the peek item", () => {
    const attention = deriveRabbitAttention(model([item("needs", "older", 10 * 60_000), item("needs", "newer", 30_000)]), NOW);
    expect(attention.topNeed?.title).toBe("newer");
  });

  it("holds its invariants for any inbox", () => {
    forAll(300, (g) => {
      const entries = Array.from({ length: g.int(0, 40) }, () => ({
        group: g.pick(["needs", "running", "done"] as const), ageMs: g.int(0, 3 * 24 * 60 * 60_000),
      }));
      const attention = deriveRabbitAttention(model(entries.map((entry, index) => item(entry.group, `k${index}`, entry.ageMs))), NOW);
      // needs-you iff count > 0; the peek item exists iff something needs you.
      expect(attention.state === "needs").toBe(attention.needsCount > 0);
      expect(attention.topNeed === null).toBe(attention.needsCount === 0);
      if (attention.state === "working") expect(attention.runningCount).toBeGreaterThan(0);
      expect(attention.needsCount).toBeLessThanOrEqual(entries.filter((entry) => entry.group === "needs").length);
    });
  });
});

describe("sameAttention", () => {
  it("treats a new target for the same item as a change, so the peek never opens a stale terminal", () => {
    const first = deriveRabbitAttention(model([item("needs", "fix-ci", 60_000, { target: { kind: "terminal", key: "tab-1" } })]), NOW);
    const moved = deriveRabbitAttention(model([item("needs", "fix-ci", 60_000, { target: { kind: "terminal", key: "tab-2" } })]), NOW);
    expect(sameAttention(first, moved)).toBe(false);
    expect(sameAttention(first, deriveRabbitAttention(model([item("needs", "fix-ci", 60_000, { target: { kind: "terminal", key: "tab-1" } })]), NOW))).toBe(true);
  });
});

describe("rabbitAriaLabel", () => {
  it("says how many need you", () => {
    expect(rabbitAriaLabel({ state: "needs", needsCount: 2, runningCount: 0, topNeed: null })).toBe("Matrix agent, 2 need you");
    expect(rabbitAriaLabel({ state: "needs", needsCount: 1, runningCount: 0, topNeed: null })).toBe("Matrix agent, 1 needs you");
    expect(rabbitAriaLabel({ state: "working", needsCount: 0, runningCount: 3, topNeed: null })).toBe("Matrix agent, working");
    expect(rabbitAriaLabel({ state: "idle", needsCount: 0, runningCount: 0, topNeed: null })).toBe("Matrix agent");
  });
});
