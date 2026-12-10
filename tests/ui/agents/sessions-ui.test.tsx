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
    expect(sessionMenu(node("a")).flat().filter(item => item.destructive).map(item => item.action)).toEqual(["delete"]);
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
    fireEvent.click(screen.getByRole("treeitem", { name: /child/ }));
    const details = screen.getByLabelText("child details");
    expect(details).toHaveTextContent("Parentroot");
    expect(details).toHaveTextContent("team=ux");
    expect(details).toHaveTextContent("Ends with the parent");
    expect(details).toHaveTextContent("by an agent");
    // Figma 80.7: the details pane's primary action is Focus (opens the pane).
    fireEvent.click(screen.getByRole("button", { name: "Focus" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "child" }));
  });

  // Fault: each row must say where it runs and its live state in words (Figma 80.7), not only a coloured dot.
  it("shows each row's placement, computer and state, and folds finished children into a Show row", () => {
    const nodes = [
      node("root", { createdAt: new Date(NOW).toISOString() }),
      node("blocked", { parentNodeId: "root", depth: 1, placement: "split_right", agentStatus: "blocked" }),
      node("lint", { parentNodeId: "root", depth: 1, state: "finished", exitCode: 0, agentStatus: "done" }),
    ];
    render(<SpaceTree nodes={nodes} computerName="Main computer" now={NOW} onOpen={vi.fn()} />);
    const blocked = screen.getByRole("treeitem", { name: /blocked/ });
    expect(blocked).toHaveTextContent("split right · Main computer");
    expect(blocked).toHaveTextContent("Needs you");
    expect(screen.getByRole("treeitem", { name: /root/ })).toHaveTextContent("Working");
    // Started under a minute ago reads "just now", never "now ago" (seen live in the Fleet drawer).
    expect(screen.getByLabelText("root details")).toHaveTextContent("Startedjust now · by you");
    expect(screen.queryByRole("treeitem", { name: /lint/ })).toBeNull();
    expect(screen.getByText("1 finished")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByRole("treeitem", { name: /lint/ })).toHaveTextContent("Exited 0");
  });

  // Fault (review): a role=tree without arrow keys; Enter must open like double-click.
  it("moves through rows with the arrow keys, Home and End, and opens the focused row on Enter", () => {
    const nodes = [node("root"), node("a", { parentNodeId: "root", depth: 1 }), node("b", { parentNodeId: "root", depth: 1, createdAt: new Date(NOW).toISOString() })];
    const onOpen = vi.fn();
    render(<SpaceTree nodes={nodes} computerName="Main computer" now={NOW} onOpen={onOpen} />);
    const [root, a, b] = screen.getAllByRole("treeitem");
    expect(root!.tabIndex).toBe(0);
    expect(a!.tabIndex).toBe(-1);
    root!.focus();
    fireEvent.keyDown(root!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(a);
    expect(a).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(a!, { key: "End" });
    expect(document.activeElement).toBe(b);
    fireEvent.keyDown(b!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(a);
    fireEvent.keyDown(a!, { key: "Home" });
    expect(document.activeElement).toBe(root);
    fireEvent.keyDown(root!, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "root" }));
  });

  it("says when nothing was spawned", () => {
    render(<SpaceTree nodes={[]} computerName="Main" now={NOW} onOpen={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("Nothing spawned yet");
  });
});
