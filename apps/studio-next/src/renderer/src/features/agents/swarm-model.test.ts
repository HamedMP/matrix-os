import { describe, expect, it } from "vitest";
import type { ActivityInboxItem, AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { chipCountsOf, matchesQuery, swarmRows } from "./swarm-model";
import { goalFormError } from "./NewGoalDialog";
import { FIXTURE_NODES, FIXTURE_SWARM_QUESTIONS } from "./running-fixtures";

function node(id: string, patch: Partial<AgentNode> = {}): AgentNode {
  return {
    id, computerId: null, workspaceId: "tws", tabId: `tt_${id}`, parentNodeId: null, spaceId: null, name: id, labels: { project: "kiki" }, harness: "codex",
    template: null, placement: "tab", focus: false, lifetime: "outlive", state: "live", createdBy: "user", depth: 0, exitCode: null, agentStatus: "working",
    statusMessage: "building ios", pinned: false, archived: false, revision: 1, createdAt: "2026-12-09T20:00:00Z", lastProgressAt: "2026-12-09T21:00:00Z", ...patch,
  };
}
const question = (tabId: string): ActivityInboxItem => ({
  id: "00000000-0000-4000-8000-000000000001", source: "terminal", sourceRef: "x", kind: "question", title: "Which headline?", preview: "Which headline should I keep?",
  harness: "codex", computerId: null, target: { kind: "terminal", workspaceId: "tws", tabId }, actions: [], state: "open", revision: 1, suggestedReplies: ["The first"],
  readAt: null, readDevice: null, snoozedUntil: null, seq: 1, createdAt: "2026-12-09T21:00:00Z", updatedAt: "2026-12-09T21:00:00Z",
});

describe("Swarm overview (5.2)", () => {
  it("the Figma fixture's blocked agents carry their questions inline", () => {
    const rows = swarmRows(FIXTURE_NODES, FIXTURE_SWARM_QUESTIONS);
    const blocked = rows.filter((row) => row.question);
    expect(blocked.map((row) => row.entry.node.id)).toEqual(["ux-pass", "flaky"]);
    expect(blocked.every((row) => row.status === "needs-you" && row.question!.suggestedReplies.length === 2)).toBe(true);
  });

  it("marks an agent Needs you when its own computer's inbox has a question for its terminal", () => {
    const rows = swarmRows([{ node: node("a"), slot: "primary" }, { node: node("b"), slot: "laptop" }], [
      { item: question("tt_a"), slot: "primary" },
      { item: question("tt_b"), slot: "primary" },
    ]);
    expect(rows.map((row) => [row.entry.node.id, row.status])).toEqual([["a", "needs-you"], ["b", "working"]]);
    expect(chipCountsOf(rows)).toMatchObject({ all: 2, "needs-you": 1, working: 1 });
  });

  it("filters by name, harness, project and the status line, and drops archived agents", () => {
    const rows = swarmRows([{ node: node("ios-preview"), slot: "primary" }, { node: node("old", { archived: true }), slot: "primary" }], []);
    expect(rows).toHaveLength(1);
    expect(matchesQuery(rows[0]!, "kiki")).toBe(true);
    expect(matchesQuery(rows[0]!, "IOS")).toBe(true);
    expect(matchesQuery(rows[0]!, "billing")).toBe(false);
  });

  it("counts the same agents as Agents › Running: a finished one only on the day it finished", () => {
    const now = new Date("2026-12-10T14:00:00Z");
    const rows = swarmRows([
      { node: node("live"), slot: "primary" },
      { node: node("today", { agentStatus: "done", lastProgressAt: "2026-12-10T09:00:00Z" }), slot: "primary" },
      { node: node("last-week", { agentStatus: "done", lastProgressAt: "2026-12-03T09:00:00Z" }), slot: "primary" },
    ], [], now);
    expect(rows.map((row) => row.entry.node.id).sort()).toEqual(["live", "today"]);
  });
});

describe("New goal form", () => {
  const ok = { title: "WS-9", computerIds: ["studio-qa"], total: 3, budget: "25", specPath: "specs/2787/spec.md" };
  it("accepts a complete goal and explains each refusal in plain words", () => {
    expect(goalFormError(ok)).toBeNull();
    expect(goalFormError({ ...ok, title: " " })).toBe("Name the goal.");
    expect(goalFormError({ ...ok, computerIds: [] })).toBe("Pick at least one computer.");
    expect(goalFormError({ ...ok, total: 17 })).toBe("At most 16 agents per goal.");
    expect(goalFormError({ ...ok, budget: "60" })).toBe("Budget is whole dollars, up to $50.");
    expect(goalFormError({ ...ok, specPath: "../etc/passwd" })).toBe("Spec path is relative, like specs/2787/spec.md.");
  });
});
