// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { sessionMenu } from "../../../packages/ui/src/agents/session-menu";
import { SpaceTree } from "../../../packages/ui/src/agents/SpaceTree";
import { treeRows } from "../../../packages/ui/src/agents/nodes-model";
import { SidebarAgentArchive } from "../../../packages/ui/src/agents/SidebarAgentArchive";
import { emptyComputerInbox } from "../../../packages/ui/src/agents/inbox-model";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { sidebarRowMenus } from "../../../packages/ui/src/studio/registry/registries";
import { rowMenuContext } from "../../../packages/ui/src/studio/shell/menu-model";
import { webStudioComputer, webTerminalSessions } from "../../../shell/src/components/studio/web-studio-terminals";

HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };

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

  it("archives the observed terminal on its own slot after confirmation and refuses a replaced session", async () => {
    const incarnation = "ti_" + "a".repeat(32);
    const sessions = webTerminalSessions({ workspaces: [{ id: "ws", tabs: [{ id: "tab", name: "Worker", status: "active", incarnation }] }] });
    const computer = webStudioComputer({ id: "computer:primary", label: "QA Laptop", connected: true, sessions, projects: [], now: NOW });
    const ctx = rowMenuContext({ type: "session", key: "row", depth: 2, computerId: computer.id, projectId: "__loose__", session: computer.projects[0]!.sessions[0]! })!;
    const worker = node("host:ws:tab:" + incarnation, { computerId: "host", workspaceId: "ws", tabId: "tab", name: "Worker" });
    const snapshot = { ...emptyComputerInbox("preview", "QA Laptop"), nodesStatus: "ready" as const, nodes: { [worker.id]: worker } };
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ node: { ...worker, archived: true } })));
    const client = createAgentsClient({ request, socketUrl: () => "" });
    const store = { subscribe: () => () => undefined, getSnapshot: () => [snapshot], clientFor: (slot: string) => slot === "preview" ? client : null };
    render(<SidebarAgentArchive store={store} rowComputerId={computer.id} runtimeSlot="preview" />);
    const action = sidebarRowMenus.get("agents.session.archive")!;
    expect(action.when?.(ctx)).toBe(true);
    expect(action.when?.({ ...ctx, incarnation: undefined })).toBe(false);
    expect(action.when?.({ ...ctx, computerId: "computer:other" })).toBe(false);
    act(() => action.run?.(ctx));
    expect(request).not.toHaveBeenCalled();
    delete snapshot.nodes[worker.id];
    fireEvent.click(screen.getByRole("button", { name: "Stop and archive" }));
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("This session changed");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    snapshot.nodes[worker.id] = worker;
    act(() => action.run?.(ctx));
    snapshot.nodes[worker.id] = { ...worker, state: "finished" };
    fireEvent.click(screen.getByRole("button", { name: "Stop and archive" }));
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("This session changed");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    snapshot.nodes[worker.id] = worker;
    act(() => action.run?.(ctx));
    fireEvent.click(screen.getByRole("button", { name: "Stop and archive" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(request).toHaveBeenCalledExactlyOnceWith(`/api/agents/sessions/${encodeURIComponent(worker.id)}/archive`,
      expect.objectContaining({ method: "POST", body: JSON.stringify({ confirmStop: true }) }));
  });

  it("offers Archive for live herdr presence without a recorded Agents node", async () => {
    const workspaceId = "tws_" + "a".repeat(32);
    const tabId = "tt_" + "b".repeat(32);
    const incarnation = "ti_" + "c".repeat(32);
    const sessions = webTerminalSessions({ workspaces: [{ id: workspaceId, tabs: [{ id: tabId, name: "Reported worker", status: "active", incarnation }] }] });
    const computer = webStudioComputer({ id: "computer:preview", label: "QA Laptop", connected: true, sessions, projects: [], now: NOW });
    const ctx = rowMenuContext({ type: "session", key: "row", depth: 2, computerId: computer.id, projectId: "__loose__", session: computer.projects[0]!.sessions[0]! })!;
    const worker = node("host:" + workspaceId + ":" + tabId + ":" + incarnation, {
      computerId: "host", workspaceId, tabId, state: "finished", archived: true, name: "Reported worker",
    });
    const snapshot = { ...emptyComputerInbox("preview", "QA Laptop"), nodesStatus: "ready" as const };
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ node: worker })));
    const client = createAgentsClient({ request, socketUrl: () => "" });
    const store = { subscribe: () => () => undefined, getSnapshot: () => [snapshot], clientFor: (slot: string) => slot === "preview" ? client : null };
    let liveIncarnation = incarnation;
    render(<SidebarAgentArchive store={store} rowComputerId={computer.id} runtimeSlot="preview"
      readReportedAgentTitle={row => row.incarnation === liveIncarnation ? "Reported worker" : undefined} />);

    const archive = sidebarRowMenus.get("agents.session.archive")!;
    expect(archive.when?.(ctx)).toBe(true);
    expect(archive.when?.({ ...ctx, id: "local:tab" })).toBe(false);
    expect(archive.when?.({ ...ctx, computerId: "computer:primary" })).toBe(false);

    act(() => archive.run?.(ctx));
    expect(screen.getByRole("dialog", { name: "Stop and archive Reported worker?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(request).not.toHaveBeenCalled();

    act(() => archive.run?.(ctx));
    liveIncarnation = "ti_" + "d".repeat(32);
    fireEvent.click(screen.getByRole("button", { name: "Stop and archive" }));
    expect(screen.getByRole("alert")).toHaveTextContent("This session changed");
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    liveIncarnation = incarnation;
    act(() => archive.run?.(ctx));
    fireEvent.click(screen.getByRole("button", { name: "Stop and archive" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(request).toHaveBeenCalledExactlyOnceWith("/api/agents/sessions/archive-terminal",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ workspaceId, tabId, incarnation, confirmStop: true }) }));
  });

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
