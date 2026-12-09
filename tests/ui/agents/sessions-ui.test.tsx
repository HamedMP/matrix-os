// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { sessionMenu } from "../../../packages/ui/src/agents/session-menu";
import { SpaceTree } from "../../../packages/ui/src/agents/SpaceTree";
import { treeRows } from "../../../packages/ui/src/agents/nodes-model";

const NOW = Date.parse("2026-12-08T05:00:00Z");
function node(id: string, overrides: Partial<AgentNode> = {}): AgentNode {
  return {
    id, computerId: "main", workspaceId: "w1", tabId: id, parentNodeId: null, spaceId: null, name: id, labels: {}, harness: "claude", template: null,
    placement: "tab", focus: false, lifetime: "outlive", state: "live", createdBy: "user", depth: 0, exitCode: null, agentStatus: "working",
    statusMessage: null, pinned: false, archived: false, revision: 1, createdAt: new Date(NOW - 60_000).toISOString(), lastProgressAt: new Date(NOW).toISOString(), ...overrides,
  };
}

describe("agent-session menu (L10.2) and space tree (80.7)", () => {
  afterEach(cleanup);

  it("orders the menu like L10.2, hides absent interfaces, and drops Stop for a finished session", () => {
    const labels = (items: ReturnType<typeof sessionMenu>) => items.map((group) => group.map((item) => item.label));
    expect(labels(sessionMenu(node("a")))).toEqual([["Open in new tab", "Open to the side", "Rename", "Pin"], ["Stop agent", "Archive", "Delete"]]);
    expect(labels(sessionMenu(node("a", { agentStatus: "blocked", pinned: true }), { fork: true, share: true }))).toEqual([
      ["Open (needs you)", "Open to the side", "Rename", "Unpin", "Fork session", "Share read-only link…"], ["Stop agent", "Archive", "Delete"],
    ]);
    expect(labels(sessionMenu(node("a", { state: "finished", exitCode: 0 })))[1]).toEqual(["Archive", "Delete"]);
  });

  it("lists parents before children with depth, and shows the selected node's details", () => {
    const nodes = [node("child", { parentNodeId: "root", depth: 1, createdBy: "agent", lifetime: "end_with_parent", labels: { team: "ux" } }), node("root"), node("grand", { parentNodeId: "child", depth: 2 })];
    expect(treeRows(nodes).map((row) => [row.node.id, row.depth])).toEqual([["root", 0], ["child", 1], ["grand", 2]]);
    const onOpen = vi.fn();
    render(<SpaceTree nodes={nodes} computerName="Main computer" now={NOW} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("treeitem", { name: /child/ }).querySelector("button")!);
    const details = screen.getByLabelText("child details");
    expect(details).toHaveTextContent("Parentroot");
    expect(details).toHaveTextContent("team=ux");
    expect(details).toHaveTextContent("Ends with the parent");
    expect(details).toHaveTextContent("by an agent");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "child" }));
  });

  it("says when nothing was spawned", () => {
    render(<SpaceTree nodes={[]} computerName="Main" now={NOW} onOpen={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("Nothing spawned yet");
  });
});
