// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActivityInboxItemSchema, AgentNodeSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { applyNodeList, emptyComputerInbox } from "../../../packages/ui/src/agents/inbox-model";
import type { AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";

afterEach(cleanup);

it("opens the full page on Running and explains why New agent is unavailable", () => {
  const computers = [emptyComputerInbox("main", "Main computer")];
  const store: AgentsInboxStore = {
    getSnapshot: () => computers, subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(), opened: vi.fn(),
    clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
  };
  render(<AgentsPage store={store} device="web" onOpen={vi.fn()} onBack={vi.fn()} />);
  expect(screen.getByRole("tab", { name: /Running/, selected: true })).toBeVisible();
  const header = within(screen.getByRole("button", { name: "Back to app" }).closest("header")!);
  expect(header.getByRole("heading", { name: "Agents" })).toBeVisible();
  expect(header.getByText("across 1 computer")).toBeVisible();
  const grouping = within(header.getByRole("group", { name: "Group agents by" }));
  expect(grouping.getByRole("button", { name: "Status", pressed: true })).toBeVisible();
  expect(grouping.getByRole("button", { name: "Machine" })).toBeVisible();
  expect(grouping.getByRole("button", { name: "Project" })).toBeVisible();
  expect(header.getByRole("button", { name: "All computers" })).toBeVisible();
  const launch = header.getByRole("button", { name: "New agent" });
  expect(launch).toBeDisabled();
  expect(launch).toHaveAccessibleDescription("Connect a computer to start an agent.");
  fireEvent.click(launch);
  expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: /Activity/ }));
  expect(screen.getByRole("tab", { name: /Activity/, selected: true })).toBeVisible();
  expect(header.getByRole("group", { name: "Group agents by" })).toBeVisible();
  expect(header.getByRole("button", { name: "All computers" })).toBeVisible();
  expect(header.getByRole("button", { name: "New agent" })).toBeDisabled();
  expect(header.getByText("across 1 computer")).toBeVisible();
});

it("offers New agent when a later computer has a launch client", () => {
  const computers = [emptyComputerInbox("main", "Main computer"), emptyComputerInbox("build", "Build server")];
  const client = createAgentsClient({ request: vi.fn(), socketUrl: vi.fn() });
  const store: AgentsInboxStore = {
    getSnapshot: () => computers, subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(), opened: vi.fn(),
    clientFor: id => id === "build" ? client : null, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
  };
  render(<AgentsPage store={store} device="electron" onOpen={vi.fn()} onBack={vi.fn()} />);
  expect(screen.getByRole("button", { name: "New agent" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "More agent views" })).toBeNull();
});

it.each(["web", "electron"])("keeps ordinary Activity grouped and lets %s compare and close read-only details during a partial outage", (device) => {
  const at = "2026-12-08T10:00:00.000Z";
  const entries = ["question", "done", "done"].map((kind, index) => ActivityInboxItemSchema.parse({
    id: `00000000-0000-4000-8000-00000000000${index + 1}`, source: index === 2 ? "rabbit" : "terminal", sourceRef: `task-${index}`,
    kind, state: "open", revision: 1, title: ["Review changes", "Completed run", "Rabbit update"][index],
    preview: "Last report", computerId: "main", target: { kind: "terminal", workspaceId: "ws", tabId: `tab-${index}` },
    harness: null, readAt: null, readDevice: null, snoozedUntil: null,
    actions: [], suggestedReplies: [], seq: index + 1, createdAt: at, updatedAt: at,
  }));
  const computers = [{ ...emptyComputerInbox("main", "Main computer"), status: "ready" as const, connection: "live" as const,
    items: Object.fromEntries(entries.map(item => [item.id, item])) },
    { ...emptyComputerInbox("remote", "Remote computer"), status: "error" as const, connection: "offline" as const }];
  const store: AgentsInboxStore = { getSnapshot: () => computers, subscribe: () => () => undefined, start: vi.fn(), stop: vi.fn(),
    retry: vi.fn(), act: vi.fn(), opened: vi.fn(), clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn() };
  const open = vi.fn();
  render(<AgentsPage store={store} device={device} onOpen={open} onBack={vi.fn()} />);
  fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));
  expect(screen.queryByRole("group", { name: "Activity filters" })).toBeNull();
  const list = within(screen.getByRole("region", { name: "Activity items" }));
  for (const name of ["Needs you · 1", "Finished", "Rabbits"]) expect(list.getByRole("heading", { name })).toBeVisible();
  const detail = (name: string) => within(screen.getByRole("article", { name }));
  for (const direction of ["right", "down"]) {
    fireEvent.click(detail("Review changes").getByRole("button", { name: `Split ${direction}` }));
    fireEvent.click(list.getByRole("button", { name: /Rabbit update/ }));
    expect(detail("Review changes").getByText("Last report")).toBeVisible();
    expect(screen.getByRole("article", { name: "Rabbit update" }).parentElement).toHaveAttribute("data-split", direction);
    fireEvent.click(detail("Rabbit update").getByRole("button", { name: "Close preview" }));
    expect(screen.queryByRole("article", { name: "Rabbit update" })).toBeNull();
  }
  fireEvent.click(detail("Review changes").getByRole("button", { name: "Close preview" }));
  expect(screen.queryByRole("article")).toBeNull();
  fireEvent.click(list.getByRole("button", { name: /Completed run/ }));
  expect(screen.getByRole("article", { name: "Completed run" })).toBeVisible();
  expect(store.act).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("shows the full Activity header and scopes its list and read action to the selected computer", async () => {
  const at = "2026-12-10T12:00:00.000Z";
  const computers = ["Main", "Build"].map((name, index) => {
    const computerId = name.toLowerCase();
    const item = ActivityInboxItemSchema.parse({
      id: `00000000-0000-4000-8000-00000000000${index + 1}`,
      source: "terminal", sourceRef: "task", kind: "question", state: "open", revision: 1,
      title: `Review on ${name}`, preview: null, computerId, target: { kind: "none" },
      harness: null, readAt: null, readDevice: null, snoozedUntil: null, actions: [],
      suggestedReplies: [], seq: 1, createdAt: at, updatedAt: at,
    });
    return { ...applyNodeList(emptyComputerInbox(computerId, name), []),
      status: "ready" as const, connection: "live" as const, items: { [item.id]: item } };
  });
  const client = createAgentsClient({ request: vi.fn(), socketUrl: vi.fn() });
  const store: AgentsInboxStore = {
    getSnapshot: () => computers, subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(), opened: vi.fn(),
    clientFor: () => client, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
  };
  render(<AgentsPage store={store} device="electron" onOpen={vi.fn()} onBack={vi.fn()} />);
  fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));
  const header = within(screen.getByRole("button", { name: "Back to app" }).closest("header")!);
  expect(header.getByText("0 across 2 computers")).toBeVisible();
  expect(header.getByRole("button", { name: "New agent" })).toBeEnabled();

  const list = within(screen.getByRole("region", { name: "Activity items" }));
  expect(list.getByRole("button", { name: /Review on Main/ })).toBeVisible();
  expect(list.getByRole("button", { name: /Review on Build/ })).toBeVisible();
  fireEvent.keyDown(header.getByRole("button", { name: "All computers" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Build" }));
  expect(screen.getByRole("tab", { name: /^Activity/, selected: true })).toBeVisible();
  expect(list.queryByRole("button", { name: /Review on Main/ })).toBeNull();
  expect(list.getByRole("button", { name: /Review on Build/ })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
  expect(store.markAllRead).toHaveBeenCalledExactlyOnceWith("electron", "build");
  fireEvent.click(header.getByRole("button", { name: "Machine" }));
  expect(screen.getByRole("tab", { name: /^Running/, selected: true })).toBeVisible();
  expect(header.getByRole("button", { name: "Machine", pressed: true })).toBeVisible();
  expect(header.getByRole("button", { name: "Build" })).toBeVisible();
});

it("keeps the connected Rabbits view selected as its inventory count changes", () => {
  const computers = [emptyComputerInbox("main", "Main computer")];
  const store: AgentsInboxStore = {
    getSnapshot: () => computers, subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(), opened: vi.fn(), clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
  };
  const props = { store, onOpen: vi.fn(), device: "test" };
  const content = <section aria-label="Connected rabbits">Research rabbit</section>;
  const { rerender } = render(<AgentsPage {...props} rabbits={{ count: null, content }} />);
  expect(screen.getAllByRole("tab").map((entry) => entry.textContent?.trim().split(" ")[0])).toEqual(["Running", "Rabbits", "Activity"]);
  expect(screen.queryByRole("region", { name: "Connected rabbits" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Rabbits" }));
  expect(screen.getByRole("region", { name: "Connected rabbits" })).toBeVisible();
  rerender(<AgentsPage {...props} rabbits={{ count: 4, content }} />);
  expect(screen.getByRole("tab", { name: "Rabbits 4" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("region", { name: "Connected rabbits" })).toBeVisible();
  rerender(<AgentsPage {...props} rabbits={{ count: 0, content }} />);
  expect(screen.getByRole("tab", { name: "Rabbits 0" })).toHaveAttribute("aria-selected", "true");
  rerender(<AgentsPage {...props} />);
  expect(screen.queryByRole("tab", { name: /Rabbits/ })).toBeNull();
  expect(screen.getByRole("tab", { name: /Activity/ })).toHaveAttribute("aria-selected", "true");
});

it("gives empty Activity the full Studio surface and shows the preview split only with an item", () => {
  const computer = { ...emptyComputerInbox("main", "Main computer"), status: "ready" as const, connection: "live" as const };
  let computers = [computer];
  const store: AgentsInboxStore = {
    getSnapshot: () => computers,
    subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(),
    opened: vi.fn(), clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
  };
  const page = <AgentsPage store={store} onOpen={vi.fn()} device="test" />;
  const { rerender } = render(page);
  const empty = screen.getByText("You're all caught up");
  expect(screen.getByRole("tab", { name: "Activity 0" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("across 1 computer")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mark all read" })).toBeNull();
  expect(empty.closest("[class*='grid-cols-']")).toBeNull();
  expect(screen.getByText("Approvals, finished runs, and rabbit updates appear here.")).toBeVisible();
  expect(within(screen.getByTestId("agents-inbox-caught-up")).queryByRole("button")).toBeNull();
  rerender(<AgentsPage store={store} onOpen={vi.fn()} device="test" windowTitled />);
  expect(screen.queryByRole("heading", { name: "Agents" })).toBeNull();
  expect(screen.getByRole("region", { name: "Agents" }).style.background).toBe("var(--studio-surface-base, var(--card))");
  // Activity shows agent terminal text: the page stays out of session replay.
  expect(screen.getByRole("region", { name: "Agents" })).toHaveClass("ph-no-capture");
  // Full-page presentation (Figma 4.3): the host passes onBack and the header shows Back to app.
  const back = vi.fn();
  rerender(<AgentsPage store={store} onOpen={vi.fn()} device="test" onBack={back} />);
  fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
  expect(back).toHaveBeenCalledOnce();
  // Figma 90.1: a host that runs mission control adds Board as a clickable Agents tab.
  rerender(<AgentsPage store={store} onOpen={vi.fn()} device="test" board={{ count: 17, content: <p>Goals board</p> }} />);
  fireEvent.click(screen.getByRole("tab", { name: "Board 17" }));
  expect(screen.getByTestId("agents-board")).toHaveTextContent("Goals board");
  // Figma 85.1: the subtitle counts goals on Board ("17 goals across 1 computer"; "1 goal").
  expect(screen.getByText("17 goals across 1 computer")).toBeVisible();
  rerender(<AgentsPage store={store} onOpen={vi.fn()} device="test" board={{ count: 1, content: <p>Goals board</p> }} />);
  expect(screen.getByText("1 goal across 1 computer")).toBeVisible();
  rerender(<AgentsPage store={store} onOpen={vi.fn()} device="test" board={{ count: null, content: <p>Goals board</p> }} />);
  expect(screen.getByText("across 1 computer")).toBeVisible();
  rerender(<AgentsPage store={store} onOpen={vi.fn()} device="test" board={{ count: 17, content: <p>Goals board</p> }} />);
  // Figma 85.1/85.13: Board keeps the page's grouping, computer filter and New agent; picking a grouping shows Running.
  expect(screen.getByRole("group", { name: "Group agents by" })).toBeVisible();
  expect(screen.getByRole("button", { name: /All computers/ })).toBeVisible();
  fireEvent.click(within(screen.getByRole("group", { name: "Group agents by" })).getByRole("button", { name: "Machine" }));
  expect(screen.getByRole("tab", { name: /^Running/ })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));

  const at = "2026-12-08T10:00:00.000Z";
  const item = ActivityInboxItemSchema.parse({
    id: "00000000-0000-4000-8000-000000000001", source: "terminal", sourceRef: "w1:ask", kind: "question", state: "open", revision: 1,
    title: "ux-pass", preview: "Wants to edit 3 files", harness: null, computerId: "main", target: { kind: "none" },
    actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, seq: 1, createdAt: at, updatedAt: at,
  });
  computers = [{ ...computer, items: { [item.id]: item } }];
  rerender(<AgentsPage store={store} onOpen={vi.fn()} device="test" />);
  const preview = screen.getByRole("article", { name: "ux-pass" });
  expect(preview).toBeVisible();
  expect(screen.queryByText("You're all caught up")).not.toBeInTheDocument();
  // Figma 3c.3: the first row is selected and its waiting prompt is tinted in the pane.
  expect(screen.getByTestId("agents-inbox-row")).toHaveAttribute("aria-current", "true");
  expect(preview).toHaveAttribute("data-tone", "needs-you");
  expect(within(preview).getByText("Wants to edit 3 files").closest(".agents-pane-prompt")).toHaveAttribute("data-tone", "needs-you");
  expect(screen.getByRole("tab", { name: "Activity 1" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
  expect(store.markAllRead).toHaveBeenCalledWith("test");
});

it("groups Running cards by the attention their agents need across computers", () => {
  const at = "2026-12-08T10:00:00.000Z";
  const blocked = AgentNodeSchema.parse({
    id: "main:w1:ux:1", computerId: "main", workspaceId: "w1", tabId: "ux", parentNodeId: null, spaceId: null,
    name: "ux-pass", labels: {}, harness: "codex", template: null, placement: "tab", focus: true, lifetime: "outlive",
    state: "live", createdBy: "user", depth: 0, exitCode: null, agentStatus: "blocked", statusMessage: "Wants to edit 3 files",
    pinned: false, archived: false, revision: 1, createdAt: at, lastProgressAt: at,
  });
  const working = AgentNodeSchema.parse({
    ...blocked, id: "remote:w1:perf:1", computerId: "remote", tabId: "perf", name: "perf-trace",
    agentStatus: "working", statusMessage: "Profiling terminal attach",
  });
  const computers = [
    applyNodeList(emptyComputerInbox("remote", "Remote computer"), [working]),
    applyNodeList(emptyComputerInbox("main", "Main computer"), [blocked]),
  ];
  const store: AgentsInboxStore = {
    getSnapshot: () => computers,
    subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(),
    opened: vi.fn(), clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
  };
  const open = vi.fn();
  render(<AgentsPage store={store} onOpen={open} device="test" computerCount={2} />);
  fireEvent.click(screen.getByRole("tab", { name: "Running 2" }));
  // Figma 3c.1 subtitle: "<running> across <n> computers".
  expect(screen.getByText("2 across 2 computers")).toBeVisible();
  const sections = screen.getAllByRole("list", { name: /Needs you|Working/ });
  expect(sections.map((section) => section.getAttribute("aria-label"))).toEqual(["Needs you", "Working"]);
  expect(within(sections[0]!).getByText("ux-pass")).toBeVisible();
  fireEvent.click(within(sections[0]!).getByRole("button", { name: /ux-pass/ }));
  expect(open).toHaveBeenCalledWith({ kind: "terminal", workspaceId: "w1", tabId: "ux" }, { computerId: "main" });
});

it("filters watchdog Activity without treating a filtered list as a caught-up computer", () => {
  const at = "2026-12-09T08:00:00Z";
  const stalled = ActivityInboxItemSchema.parse({
    id: "00000000-0000-4000-8000-000000000001", source: "watchdog", sourceRef: "stall:soak",
    kind: "stalled", state: "open", revision: 1, title: "Release soak", preview: "No progress for 14 min",
    harness: "claude", computerId: "build", target: { kind: "terminal", workspaceId: "w", tabId: "soak" },
    actions: [{ type: "open", label: "Open" }], suggestedReplies: [], readAt: null, readDevice: null,
    snoozedUntil: null, seq: 1, createdAt: at, updatedAt: at,
  });
  const question = ActivityInboxItemSchema.parse({ ...stalled, id: "00000000-0000-4000-8000-000000000002",
    source: "terminal", sourceRef: "w:scope", kind: "question", title: "Confirm scope", seq: 2 });
  const computers = [{ ...emptyComputerInbox("build", "Build computer"), status: "ready" as const, connection: "live" as const,
    items: { [stalled.id]: stalled, [question.id]: question } }];
  const store: AgentsInboxStore = { getSnapshot: () => computers, subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(), opened: vi.fn(),
    clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn() };
  const open = vi.fn();
  render(<AgentsPage store={store} onOpen={open} device="test" onBack={vi.fn()} />);
  fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));
  expect(screen.queryByRole("button", { name: "Mark all read" })).toBeNull();
  const filters = within(screen.getByRole("group", { name: "Activity filters" }));
  fireEvent.click(filters.getByRole("button", { name: /^Stalled( \d+)?$/ }));
  expect(filters.getByRole("button", { name: "Stalled · 1" })).toHaveAttribute("aria-pressed", "true");
  const list = within(screen.getByRole("region", { name: "Activity items" }));
  expect(list.queryByText("Confirm scope")).toBeNull();
  fireEvent.click(list.getByRole("button", { name: "Open" }));
  expect(open).toHaveBeenCalledWith(stalled.target, { computerId: "build", item: stalled });
  fireEvent.click(filters.getByRole("button", { name: /^Permissions( \d+)?$/ }));
  expect(screen.queryByText("You're all caught up")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("No permission requests");
  fireEvent.click(filters.getByRole("button", { name: /^Questions( \d+)?$/ }));
  expect(screen.getByRole("article", { name: "Confirm scope" })).toBeVisible();
});

// Figma 3c.3 pane header: the agent's terminal name ("ux-pass") heads the pane, its harness is the faint
// line, and the question moves into the tinted prompt. Fault detected: the header showed the question and
// no agent, so two waits from one agent looked unrelated.
it("names the waiting agent's terminal in the pane header and puts the question in the prompt", () => {
  const at = "2026-12-08T10:00:00.000Z";
  const node = AgentNodeSchema.parse({
    id: "main:w1:ux:1", computerId: "main", workspaceId: "w1", tabId: "ux", parentNodeId: null, spaceId: null, name: "ux-pass", labels: {},
    harness: "codex", template: null, placement: "tab", focus: false, lifetime: "outlive", state: "live", createdBy: "user", depth: 0,
    exitCode: null, agentStatus: "blocked", statusMessage: null, pinned: false, archived: false, revision: 1, createdAt: at, lastProgressAt: at,
  });
  const item = ActivityInboxItemSchema.parse({
    id: "00000000-0000-4000-8000-000000000041", source: "terminal", sourceRef: "w1:ux", kind: "question", state: "open", revision: 1,
    title: "Allow codex to edit 3 files?", preview: "Wants to edit 3 files in shell/src/components", harness: "codex", computerId: "main",
    target: { kind: "terminal", workspaceId: "w1", tabId: "ux" }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
    seq: 1, createdAt: at, updatedAt: at,
  });
  const computers = [{ ...applyNodeList(emptyComputerInbox("main", "Main computer"), [node]), status: "ready" as const, connection: "live" as const, items: { [item.id]: item } }];
  const store: AgentsInboxStore = {
    getSnapshot: () => computers, subscribe: () => () => undefined,
    start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(), opened: vi.fn(), clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
  };
  render(<AgentsPage store={store} onOpen={vi.fn()} device="test" />);
  const pane = within(screen.getByRole("article", { name: "Allow codex to edit 3 files?" }));
  expect(pane.getByText("ux-pass")).toHaveClass("agents-pane-name");
  expect(pane.getByText("codex")).toHaveClass("agents-pane-where");
  expect(pane.getByText("Allow codex to edit 3 files?").closest(".agents-pane-prompt")).not.toBeNull();
  expect(pane.getByText("Wants to edit 3 files in shell/src/components")).toHaveClass("agents-pane-detail");
});


it("updates the stalled card every minute and clears the countdown on acknowledgement", () => {
  vi.useFakeTimers();
  try {
    const at = "2026-12-09T08:00:00Z";
    vi.setSystemTime(Date.parse(at) + 14 * 60_000);
    const stalled = { ...ActivityInboxItemSchema.parse({
      id: "00000000-0000-4000-8000-000000000057", source: "watchdog", sourceRef: "stall:countdown",
      kind: "stalled", state: "open", revision: 1, title: "Release soak", preview: "No progress for 14 min",
      harness: "claude", computerId: "main", target: { kind: "terminal", workspaceId: "w", tabId: "soak" },
      actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, seq: 1, createdAt: at, updatedAt: at,
    }), nextRepingAt: "2026-12-09T08:30:00Z" };
    const computer = { ...emptyComputerInbox("main", "Main computer"), status: "ready" as const, connection: "live" as const };
    let snapshot = [{ ...computer, items: { [stalled.id]: { ...stalled } } }];
    const listeners = new Set<() => void>();
    const store: AgentsInboxStore = {
      getSnapshot: () => snapshot,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      start: vi.fn(), stop: vi.fn(), retry: vi.fn(), act: vi.fn(), opened: vi.fn(),
      clientFor: () => null, workspaceProjects: vi.fn(), markAllRead: vi.fn(),
    };
    render(<AgentsPage store={store} device="test" onOpen={vi.fn()} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));
    expect(screen.getByText(/re-ping in 16m/)).toBeVisible();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText(/re-ping in 15m/)).toBeVisible();
    act(() => {
      snapshot = [{ ...computer, items: { [stalled.id]: { ...stalled, readAt: new Date().toISOString() } } }];
      listeners.forEach(listener => listener());
    });
    expect(screen.queryByText(/re-ping in/)).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
