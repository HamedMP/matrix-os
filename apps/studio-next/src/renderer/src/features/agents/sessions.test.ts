import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { describe, expect, it } from "vitest";
import { agentRow } from "./sessions";

function node(patch: Partial<AgentNode>): AgentNode {
  return {
    id: "n1", computerId: "primary", workspaceId: "tws_main", tabId: "tt_1", parentNodeId: null, spaceId: null, name: "ux-pass",
    labels: {}, harness: "codex", template: null, placement: "tab", focus: false, lifetime: "outlive", state: "live", createdBy: "user",
    depth: 0, exitCode: null, agentStatus: "working", statusMessage: null, pinned: false, archived: false, revision: 1,
    createdAt: "2026-12-10T01:00:00.000Z", lastProgressAt: "2026-12-10T01:58:00.000Z", ...patch,
  };
}
const now = new Date("2026-12-10T02:00:00.000Z");
const projects = { primary: [{ id: "proj_kiki", name: "kiki", slug: "kiki" }] };

// The sidebar shows every agent with its live state (Figma 3b.1 "ux-pass · codex  Needs you"), under its project.
describe("agent rows in the Studio tree", () => {
  it("reads like Figma: name · harness, Needs you in the needs-you tone", () => {
    const row = agentRow({ node: node({ agentStatus: "blocked" }), slot: "primary" }, now, projects, false);
    expect(row).toMatchObject({ title: "ux-pass · codex", status: "needs-you", meta: "Needs you", metaTone: "needs-you", computer: "primary" });
  });

  it("files the row under its project when the label names a known one, else under the computer", () => {
    expect(agentRow({ node: node({ labels: { project: "kiki" } }), slot: "primary" }, now, projects, false).project).toEqual({ id: "primary:proj_kiki", name: "kiki" });
    expect(agentRow({ node: node({ labels: { project: "unknown" } }), slot: "primary" }, now, projects, false).project).toBeUndefined();
  });

  it("shows a failed exit code and the age of a working agent", () => {
    expect(agentRow({ node: node({ exitCode: 1, agentStatus: null }), slot: "owned-1" }, now, {}, false)).toMatchObject({ status: "failed", meta: "exit 1", metaTone: "failed" });
    expect(agentRow({ node: node({}), slot: "primary" }, now, {}, false)).toMatchObject({ status: "working", meta: "2m" });
  });
});
