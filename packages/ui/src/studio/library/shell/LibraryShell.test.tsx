// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { STUDIO_SIDEBAR_ALL } from "../../model/sidebar-v1";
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
