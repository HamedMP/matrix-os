// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { fakeSocket } from "./support";

afterEach(cleanup);

const counts = { needsYou: 0, open: 0, byFilter: { all: 0, agents: 0, rabbits: 0, computers: 0 }, seq: 0 };

it("shows zero running agents only after every computer confirms its inventory, and retries the failed computer", async () => {
  let offline = true;
  const lists = vi.fn((id: string) => id === "remote" && offline
    ? Response.json({}, { status: 503 }) : Response.json({ nodes: [] }));
  const computers = ["main", "remote"].map(id => ({
    computerId: id, name: id === "main" ? "Main computer" : "Build server",
    client: createAgentsClient({
      request: async path => path.startsWith("/api/agents/inbox") ? Response.json({ items: [], nextCursor: null, counts }) : lists(id),
      socketUrl: () => "ws://localhost/ws/agents/stream", createSocket: () => fakeSocket(),
    }),
  }));
  const store = createAgentsInboxStore({ computers });
  try {
    render(<AgentsPage store={store} device="electron" onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /^Running/ }));
    expect(screen.queryByRole("tab", { name: "Running 0" })).toBeNull();
    expect(screen.queryByText("Nothing running")).toBeNull();
    act(() => store.start());
    expect(await screen.findByText(/Running agents unavailable on Build server/)).toBeVisible();
    expect(screen.queryByText("Nothing running")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));
    expect(await screen.findByText("You're all caught up")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Running" }));
    offline = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("tab", { name: "Running 0" })).toHaveAttribute("aria-selected", "true");
    const emptyState = screen.getByTestId("running-empty");
    expect(emptyState).toHaveTextContent("Nothing running");
    expect(emptyState).toHaveTextContent("Start an agent to see it here.");
    expect(within(emptyState).getByRole("button", { name: "New agent" })).toBeVisible();
    expect(lists.mock.calls.map(([id]) => id)).toEqual(["main", "remote", "remote"]);
  } finally { store.stop(); }
});

it("keeps a successful agent list when Activity fails and preserves its cards if a refresh fails", async () => {
  const at = "2026-12-08T10:00:00.000Z";
  const node = {
    id: "main:w1:build:1", computerId: "main", workspaceId: "w1", tabId: "build", parentNodeId: null, spaceId: null,
    name: "Build agent", labels: {}, harness: "codex", template: null, placement: "tab", focus: true, lifetime: "outlive",
    state: "live", createdBy: "user", depth: 0, exitCode: null, agentStatus: "working", statusMessage: null,
    pinned: false, archived: false, revision: 1, createdAt: at, lastProgressAt: at,
  };
  let nodeListAvailable = true;
  const client = createAgentsClient({
    request: async path => path === "/api/agents/nodes" && nodeListAvailable
      ? Response.json({ nodes: [node] }) : Response.json({}, { status: 503 }),
    socketUrl: () => "ws://localhost/ws/agents/stream", createSocket: () => fakeSocket(),
  });
  const store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client }] });
  try {
    render(<AgentsPage store={store} device="electron" onOpen={vi.fn()} />);
    act(() => store.start());
    fireEvent.click(await screen.findByRole("tab", { name: "Running 1" }));
    expect(screen.getByText("Build agent")).toBeVisible();
    nodeListAvailable = false;
    act(() => store.retry("main"));
    expect(await screen.findByText("Running agents unavailable on Main computer")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Running 1 shown" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Build agent")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("tab", { name: /^Running/ }), { key: "F10", shiftKey: true });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Space tree" }));
    expect(screen.getByRole("treeitem")).toHaveTextContent("Build agent");
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  } finally { store.stop(); }
});
