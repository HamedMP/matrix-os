// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { STUDIO_SIDEBAR_ALL } from "../../model/sidebar-v1";
import type { StudioSidebarV1Scope } from "../../model/sidebar-v1";
import type { SidebarRow } from "../../model/session-tree";
import { LibraryShell } from "./index";

afterEach(cleanup);

it("opens a new Chat from a Library page even when the host reuses its active tab", () => {
  const newChat = vi.fn();
  render(<LibraryShell
    model={{ rows: [], terminalRows: [], sections: [], label: "", count: 0 }}
    selection={STUDIO_SIDEBAR_ALL} onSelect={vi.fn()} openScope={vi.fn()} canOpen={() => true}
    onOpen={vi.fn()} onActivate={vi.fn()} onClose={vi.fn()} onNew={vi.fn()} onNewChat={newChat}
    tabs={[{ id: "chat", title: "Chat", kind: "chat", computer: { kind: "matrix", name: "Main", connection: "connected" } }]}
    activeId="chat" brand={<span>Matrix</span>} rail={null} onToggleSidebar={vi.fn()}
    main={<label>Ask anything<textarea /></label>}
    renderPage={({ route }) => route.kind === "directory" ? <h1>Projects directory</h1> : null}
  />);
  const library = within(screen.getByRole("complementary", { name: "Library" }));
  fireEvent.click(library.getByRole("button", { name: "Manage projects" }));
  expect(screen.getByRole("heading", { name: "Projects directory" })).toBeTruthy();
  fireEvent.click(library.getByRole("button", { name: /^New chat/ }));
  expect(newChat).toHaveBeenCalledOnce();
  expect(screen.getByRole("textbox", { name: "Ask anything" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Projects directory" })).toBeNull();
});

it("shows unopened live sessions for the chosen computer and scoped starts for an empty computer", () => {
  const first = { kind: "computer", id: "local" } as const;
  const second = { kind: "computer", id: "computer:b" } as const;
  const terminal: SidebarRow = { type: "session", key: "terminal-a", depth: 0, computerId: first.id, projectId: "",
    session: { id: "a", title: "Running shell", kind: "terminal", status: "working" } };
  const chat: SidebarRow = { type: "chat", key: "chat-a", depth: 0, pinned: false,
    chat: { id: "chat_a", title: "Planning chat", status: "idle", computerId: first.id } };
  const opened = vi.fn();
  const newChat = vi.fn();
  let chosen: StudioSidebarV1Scope = STUDIO_SIDEBAR_ALL;
  render(<LibraryShell
    model={{ rows: [], terminalRows: [], sections: [{ id: "computers", rows: [
      { key: first.id, scope: first, label: "First computer" }, { key: second.id, scope: second, label: "Second computer" },
    ] }], label: "", count: 2, inventory: scope => scope?.id === second.id ? [] : [terminal, chat] }}
    selection={STUDIO_SIDEBAR_ALL} onSelect={scope => { chosen = scope; }} openScope={vi.fn()} canOpen={() => true}
    onOpen={opened} onActivate={vi.fn()} onClose={vi.fn()} onNew={vi.fn()} onNewChat={() => newChat(chosen)}
    tabs={[]} activeId={null} brand={<span>Matrix</span>} rail={null} onToggleSidebar={vi.fn()}
    renderPage={() => <div>Overview</div>}
  />);

  const sidebar = within(screen.getByRole("complementary", { name: "Library" }));
  fireEvent.click(sidebar.getByRole("button", { name: "First computer" }));
  expect(sidebar.getByRole("tab", { name: "Planning chat" })).toBeTruthy();
  fireEvent.click(sidebar.getByRole("tab", { name: "Running shell" }));
  expect(opened).toHaveBeenLastCalledWith(terminal);
  fireEvent.click(sidebar.getByRole("button", { name: "Second computer" }));
  expect(sidebar.queryByRole("tab", { name: "Running shell" })).toBeNull();
  const empty = within(sidebar.getByRole("region", { name: "No sessions yet" }));
  expect(empty.getByRole("button", { name: "New terminal" })).toBeTruthy();
  fireEvent.click(empty.getByRole("button", { name: "New chat" }));
  expect(newChat).toHaveBeenLastCalledWith(second);
});

it("opens a computer overview on an explicit sidebar click even with a remembered session", () => {
  const computer = { kind: "computer", id: "local" } as const;
  const terminal: SidebarRow = { type: "session", key: "session-a", depth: 0, computerId: computer.id, projectId: "",
    session: { id: "session-a", title: "Local terminal", kind: "terminal", status: "idle" } };
  const activate = vi.fn();
  render(<LibraryShell
    model={{ rows: [], terminalRows: [terminal], label: "", count: 1,
      sections: [{ id: "computers", rows: [{ key: computer.id, scope: computer, label: "This computer" }] }] }}
    selection={STUDIO_SIDEBAR_ALL} onSelect={vi.fn()} openScope={vi.fn()} canOpen={() => true}
    onOpen={vi.fn()} onActivate={activate} onClose={vi.fn()} onNew={vi.fn()} onNewChat={vi.fn()}
    tabs={[{ id: "tab-a", title: "Local terminal", kind: "terminal", computer: { kind: "local", name: "This computer", connection: "connected" } }]}
    activeId="tab-a" sessionKey={() => terminal.key} brand={<span>Matrix</span>} rail={null} onToggleSidebar={vi.fn()}
    main={<div>Terminal engine</div>}
    renderPage={({ route }) => route.kind === "overview" ? <h1>Computer overview</h1> : null}
  />);

  const sidebar = within(screen.getByRole("complementary", { name: "Library" }));
  const computerRow = sidebar.getByRole("button", { name: "This computer" });
  fireEvent.click(computerRow);
  fireEvent.click(sidebar.getByRole("tab", { name: "Local terminal" }));
  expect(activate).toHaveBeenLastCalledWith("tab-a");
  expect(screen.queryByRole("heading", { name: "Computer overview" })).toBeNull();
  fireEvent.click(computerRow);
  expect(screen.getByRole("heading", { name: "Computer overview" })).toBeTruthy();
});

it("links an open terminal to its exact computer and project overview", () => {
  const computer = { kind: "computer", id: "local" } as const;
  const project = { kind: "project", id: "project-a", computerId: "local" } as const;
  const onSelect = vi.fn();
  render(<LibraryShell
    model={{ rows: [], terminalRows: [{ type: "session", key: "terminal-a", depth: 0, computerId: computer.id,
      projectId: project.id, session: { id: "a", title: "Terminal A", kind: "terminal", status: "idle" } }],
    sections: [{ id: "computers", rows: [{ key: "local", scope: computer, label: "This computer" }] },
      { id: "projects", rows: [{ key: "project-a", scope: project, label: "Workspace A" }, { key: "remote-a",
        scope: { ...project, computerId: "computer:remote" }, label: "Remote workspace" }] }], label: "", count: 1 }}
    selection={STUDIO_SIDEBAR_ALL} onSelect={onSelect} openScope={vi.fn()} canOpen={() => true}
    onOpen={vi.fn()} onActivate={vi.fn()} onClose={vi.fn()} onNew={vi.fn()} onNewChat={vi.fn()}
    tabs={[{ id: "active", title: "Terminal A", kind: "terminal", computer: { kind: "local", name: "This computer", connection: "connected" } }]}
    activeId="active" sessionKey={() => "terminal-a"} brand={<span>Matrix</span>} rail={null} onToggleSidebar={vi.fn()}
    main={<div>Terminal engine</div>}
    renderPage={({ route }) => route.kind === "overview" ? <h1>Overview</h1> : null}
  />);

  const crumbs = within(screen.getByRole("navigation", { name: "Session location" }));
  expect(crumbs.getByRole("button", { name: "This computer" })).toBeTruthy();
  expect(crumbs.queryByRole("button", { name: "Remote workspace" })).toBeNull();
  fireEvent.click(crumbs.getByRole("button", { name: "Workspace A" }));
  expect(onSelect).toHaveBeenLastCalledWith(project);
  expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Project · Workspace A" }).getAttribute("aria-selected")).toBe("true");
});
