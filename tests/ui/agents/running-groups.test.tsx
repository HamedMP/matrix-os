// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { fakeSocket } from "./support";
import { registerRunningCommands } from "../../../packages/ui/src/agents/running-commands";
import { studioCommands } from "../../../packages/ui/src/studio/registry/registries";

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

afterEach(cleanup);

it("groups the same agents by status, computer or their terminal workspace's project and filters the selected computer", async () => {
  const at = "2026-12-08T10:00:00.000Z";
  const workspaceId = "tws_" + "a".repeat(32);
  const childWorkspaceId = "tws_" + "b".repeat(32);
  const workspace = (id: string, projectId: string) => ({
    id, scope: "project", projectId, tabs: [], canonicalSize: { cols: 120, rows: 40 },
    status: "running", revision: 1, createdAt: at, updatedAt: at,
  });
  let buildProjectsAvailable = false;
  const projects = vi.fn((id: string) => id === "build" && !buildProjectsAvailable
    ? Response.json({}, { status: 503 }) : Response.json({ workspaces: id === "build"
      ? [workspace(workspaceId, "compiler")] : [workspace(workspaceId, "website"), workspace(childWorkspaceId, "tooling")] }));
  const counts = { needsYou: 0, open: 0, byFilter: { all: 0, agents: 0, rabbits: 0, computers: 0 }, seq: 0 };
  const open = vi.fn();
  const races = vi.fn((_id: string) => Response.json({ races: [] }));
  const spawn = vi.fn((_id: string) => Response.json({}, { status: 503 }));
  const computers = ["main", "build"].map(id => ({
    computerId: id, name: id === "main" ? "Main computer" : "Build server",
    client: createAgentsClient({
      request: async path => {
        if (path === "/api/agents/races") return races(id);
        if (path === "/api/agents/spawn") return spawn(id);
        if (path === "/api/terminal/workspaces") return projects(id);
        if (path.startsWith("/api/agents/inbox")) return Response.json({ items: [], nextCursor: null, counts });
        if (path !== "/api/agents/nodes") throw new Error("Unexpected inventory endpoint");
        const node = {
          id: id + ":w1:job:1", computerId: id, workspaceId, tabId: "job", name: id + " job",
          parentNodeId: null, spaceId: null, labels: {}, harness: "codex", template: null,
          placement: "tab", focus: true, lifetime: "outlive", state: "live", createdBy: "user", depth: 0,
          exitCode: null, agentStatus: "working", statusMessage: null, pinned: false, archived: false,
          revision: 1, createdAt: at, lastProgressAt: at,
        };
        return Response.json({ nodes: id === "build" ? [node] : [node, { ...node, id: "main:w2:child:1",
          parentNodeId: node.id, workspaceId: childWorkspaceId, tabId: "child", name: "child job", depth: 1 }] });
      }, socketUrl: () => "ws://localhost/ws/agents/stream", createSocket: () => fakeSocket(),
    }),
  }));
  const store = createAgentsInboxStore({ computers });
  try {
    const showAgents = vi.fn();
    registerRunningCommands(() => store, showAgents);
    act(() => studioCommands.get("agents.space-tree")!.run());
    expect(showAgents).toHaveBeenCalledOnce();
    render(<AgentsPage store={store} device="electron" onOpen={open} onBack={vi.fn()} />);
    act(() => store.start());
    expect(await screen.findAllByRole("tree")).not.toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    expect(within(screen.getByRole("list", { name: "Working" })).getAllByRole("listitem")).toHaveLength(2);
    const runningTab = await screen.findByRole("tab", { name: "Running 3" });
    expect(runningTab).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.keyDown(runningTab, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Space tree" }));
    expect(screen.getAllByRole("tree").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Machine" }));
    expect(within(screen.getByRole("list", { name: "Build server" })).getByText("build job")).toBeVisible();
    expect(projects).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    expect(within(await screen.findByRole("list", { name: "Project unavailable" })).getByText("build job")).toBeVisible();
    expect(within(screen.getByRole("list", { name: "website" })).getByText("main job")).toBeVisible();
    expect(within(screen.getByRole("list", { name: "tooling" })).getByText("child job")).toBeVisible();
    buildProjectsAvailable = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry projects" }));
    expect(within(await screen.findByRole("list", { name: "compiler" })).getByText("build job")).toBeVisible();
    fireEvent.click(within(screen.getByRole("list", { name: "compiler" })).getByText("build job"));
    expect(open).toHaveBeenLastCalledWith({ kind: "terminal", workspaceId, tabId: "job" }, { computerId: "build" });
    expect(projects.mock.calls.map(([id]) => id)).toEqual(["main", "build", "build"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "All computers" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Build server" }));
    expect(screen.queryByText("main job")).toBeNull();
    const filtered = await screen.findByRole("list", { name: "compiler" });
    fireEvent.click(within(filtered).getByText("build job"));
    expect(open).toHaveBeenCalledWith({ kind: "terminal", workspaceId, tabId: "job" }, { computerId: "build" });
    fireEvent.keyDown(screen.getByRole("tab", { name: /^Running/ }), { key: "F10", shiftKey: true });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Races" }));
    expect(await screen.findByText("No races yet")).toBeVisible();
    expect(races.mock.calls).toEqual([["build"]]);
    expect(screen.getByRole("tab", { name: "Running 3" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Running 3" }));
    fireEvent.click(screen.getByTestId("new-agent"));
    // New agent opens 5.3 New task on the filtered computer.
    fireEvent.change(await screen.findByLabelText("Describe the task"), { target: { value: "Run the build check" } });
    await act(async () => { fireEvent.click(screen.getByTestId("new-task-submit")); });
    expect(spawn).toHaveBeenCalledWith("build");
  } finally { store.stop(); }
});
