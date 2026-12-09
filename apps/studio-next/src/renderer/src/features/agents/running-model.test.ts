import { describe, expect, it } from "vitest";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { cardOf, groupCards, nodeStatus, visibleOnRunning } from "./running-model";

const now = new Date("2026-12-09T22:00:00.000Z");
function node(patch: Partial<AgentNode>): AgentNode {
  return {
    id: "n1", computerId: "primary", workspaceId: "tws_main", tabId: "tt_1", parentNodeId: null, spaceId: null, name: "fix-ci",
    labels: {}, harness: "claude", template: null, placement: "tab", focus: false, lifetime: "outlive", state: "live", createdBy: "user",
    depth: 0, exitCode: null, agentStatus: "working", statusMessage: "Running tests", pinned: false, archived: false, revision: 1,
    createdAt: "2026-12-09T21:00:00.000Z", lastProgressAt: "2026-12-09T21:58:00.000Z", ...patch,
  };
}

describe("Agents › Running model (3c.1)", () => {
  it("reads blocked as Needs you and a non-zero exit as Failed, even while the node is live", () => {
    expect(nodeStatus(node({ agentStatus: "blocked" }))).toBe("needs-you");
    expect(nodeStatus(node({ agentStatus: "working", exitCode: 1 }))).toBe("failed");
    expect(nodeStatus(node({ agentStatus: null, state: "starting" }))).toBe("working");
    expect(nodeStatus(node({ agentStatus: null, state: "finished" }))).toBe("done");
    expect(nodeStatus(node({ agentStatus: null }))).toBe("idle");
  });

  it("keeps finished agents only on the day they finished, and never archived ones", () => {
    expect(visibleOnRunning(node({ agentStatus: "done", lastProgressAt: "2026-12-07T10:00:00.000Z" }), now)).toBe(false);
    expect(visibleOnRunning(node({ agentStatus: "done" }), now)).toBe(true);
    expect(visibleOnRunning(node({ archived: true }), now)).toBe(false);
  });

  it("builds the card the way Figma reads it: harness · computer, a lead mark on the last line", () => {
    const card = cardOf({ node: node({ exitCode: 1, statusMessage: null, agentStatus: "error" }), slot: "primary" }, "Main computer", now);
    expect(card).toMatchObject({ status: "failed", where: "claude · Main computer", lastLine: "✗ exit 1", meta: "2m" });
    expect(cardOf({ node: node({ agentStatus: "blocked" }), slot: "primary" }, "Main computer", now).meta).toBe("Needs you");
  });

  it("groups by status in Figma order and by machine or project with the no-project group last", () => {
    const cards = [
      cardOf({ node: node({ id: "a", agentStatus: "done" }), slot: "primary" }, "Main", now),
      cardOf({ node: node({ id: "b", agentStatus: "blocked", labels: { project: "kiki" } }), slot: "laptop" }, "Laptop", now),
      cardOf({ node: node({ id: "c" }), slot: "primary" }, "Main", now),
    ];
    expect(groupCards(cards, "status", (s) => s).map((group) => group.label)).toEqual(["Needs you", "Working", "Done today"]);
    expect(groupCards(cards, "machine", (s) => (s === "primary" ? "Main computer" : "QA Laptop")).map((group) => group.label)).toEqual(["Main computer", "QA Laptop"]);
    expect(groupCards(cards, "project", (s) => s).map((group) => group.label)).toEqual(["kiki", "No project"]);
  });
});
