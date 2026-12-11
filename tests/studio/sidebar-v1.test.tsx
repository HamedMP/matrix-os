// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL, type StudioSidebarV1Scope } from "../../packages/ui/src/studio/model/sidebar-v1";
import type { SidebarComputerSource, SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import { studioTabKey, type StudioTabRef } from "@matrix-os/contracts/studio";
import { studioHost } from "../../packages/ui/src/studio/registry/studio-host";
import { studioScopeOpener } from "../../packages/ui/src/studio/shell/scope-page-open";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";

afterEach(cleanup);

it("keeps direct computer children as Spaces, with Projects and exact terminal actions in their own locations", () => {
  const computer = { id: "local", label: "Mac", kind: "local", connection: "connected", projects: [{ id: "release", name: "Release project" }], terminals: [
    { id: "t1j0", title: "t1j0", status: "idle" },
    { id: "t1j1", title: "t1j1", agentSessionTitle: "Release planning", status: "working" },
    { id: "t1j2", title: "t1j2", cwd: "/Users/fixture/matrix-os", agentSessionTitle: "Prompt fragment", status: "idle" },
    { id: "t1j3", title: "Home", cwd: "/Users/fixture/matrix-os", status: "idle", workspaceTab: {
      workspaceId: "build", workspaceName: "Build", tabId: "test", tabName: "Unit tests",
    } },
    { id: "t1j4", title: "Home", status: "idle" },
  ] } as const;
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, { computers: [computer], now: 0 }, STUDIO_SIDEBAR_ALL);
  const open = vi.fn();
  const addProject = vi.fn();
  render(<StudioSidebar computers={[computer]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={open} onAddProject={addProject}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.5} v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn() }} />);

  const computers = within(screen.getByRole("region", { name: "Computers" }));
  const projects = within(screen.getByRole("region", { name: "Projects" }));
  expect(computers.getByRole("button", { name: "Mac" })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(computers.getByRole("button", { name: "Expand Mac" }));
  expect(computers.getByRole("button", { name: "Build", exact: true })).toBeVisible();
  expect(computers.getByRole("button", { name: "Unsorted", exact: true })).toBeVisible();
  expect(computers.queryByRole("button", { name: "Release project", exact: true })).toBeNull();
  expect(projects.getByRole("button", { name: "Release project", exact: true })).toBeVisible();
  expect(computers.queryByRole("button", { name: "matrix-os", exact: true })).toBeNull();

  fireEvent.click(computers.getByRole("button", { name: "Expand Unsorted" }));
  expect(computers.queryByText(/^(?:t1j[0-4]|Unnamed terminal|Home)$/)).toBeNull();
  expect(computers.queryByRole("button", { name: "Prompt fragment" })).toBeNull();
  const unnamed = computers.getByRole("button", { name: "Open terminal t1j0" });
  expect(unnamed).toHaveAttribute("title", "t1j0");
  expect(computers.getByRole("button", { name: "Open terminal t1j4" })).toHaveAttribute("title", "t1j4");
  expect(computers.getByRole("button", { name: "Release planning" })).toHaveAttribute("title", "t1j1");
  expect(computers.getByRole("button", { name: "matrix-os" })).toHaveAttribute("title", "t1j2");
  fireEvent.click(computers.getByRole("button", { name: "Expand Build" }));
  expect(computers.getByRole("button", { name: "Unit tests" })).toHaveAttribute("title", "t1j3");
  fireEvent.click(unnamed);
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ session: expect.objectContaining({ id: "t1j0" }) }));

  fireEvent.click(projects.getByRole("button", { name: "Projects", exact: true }));
  expect(projects.queryByRole("button", { name: "Release project", exact: true })).toBeNull();
  fireEvent.click(projects.getByRole("button", { name: "Open folder…" }));
  expect(addProject).toHaveBeenCalledOnce();
});

it.each([false, true])("rolls up eligible unassigned Chat in its computer's Unsorted Space (idle shell: %s)", (withShell) => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const computer: SidebarComputerSource = {
    id: "local", label: "Mac", kind: "local", connection: "connected", projects: [],
    terminals: withShell ? [{ id: "t7", title: "Idle shell", status: "idle" }] : [],
    spaces: [{ id: "assigned", name: "Assigned" }],
  };
  const other: SidebarComputerSource = { ...computer, id: "ssh:ci", label: "CI", kind: "ssh", terminals: [] };
  const sources: SidebarSources = { computers: [computer, other], now, chats: [
    { id: "waiting", computerId: computer.id, title: "Waiting for approval", status: "needs-you" },
    { id: "assigned", computerId: computer.id, title: "Assigned Chat", status: "needs-you", spaceIds: ["assigned"] },
    { id: "archived", computerId: computer.id, title: "Archived Chat", status: "needs-you", lifecycle: { archivedAt: "2026-12-10T12:00:00Z" } },
    { id: "stale", computerId: other.id, title: "Stale Chat", status: "idle", updatedAt: "2025-01-01T12:00:00Z" },
  ] };
  function Host() {
    const [selection, onSelect] = React.useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
    const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, selection);
    return <StudioSidebar computers={[{ ...computer, projects: [] }, { ...other, projects: [] }]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
      search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.45} v1={{ model, selection, onSelect }} />;
  }
  render(<Host />);

  const computers = within(screen.getByRole("region", { name: "Computers" }));
  fireEvent.click(computers.getByRole("button", { name: "Expand Mac" }));
  fireEvent.click(computers.getByRole("button", { name: "Expand CI" }));
  const unsorted = computers.getByRole("button", { name: "Unsorted", exact: true });
  expect(unsorted).toHaveAttribute("aria-description", "Needs you");
  fireEvent.click(unsorted);
  const agents = within(screen.getByRole("tree", { name: "Sessions" }));
  expect(agents.getAllByRole("treeitem")).toEqual([agents.getByRole("treeitem", { name: /^Waiting for approval/ })]);
});

it("discloses a Space's named tab and opens its exact terminal without changing the scope", () => {
  const computer = { id: "ssh:ci", label: "CI", kind: "ssh", connection: "connected", projects: [], terminals: [
    { id: "ci/t7", title: "Home", status: "idle", workspaceTab: { workspaceId: "build", workspaceName: "Build", tabId: "test", tabName: "Unit tests" } },
  ] } as const;
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, { computers: [computer], now: 0 }, STUDIO_SIDEBAR_ALL);
  const onSelect = vi.fn();
  const onOpen = vi.fn();
  const onOpenScope = vi.fn();
  const onOpenTerminalInTab = vi.fn();
  render(<StudioSidebar computers={[computer]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={onOpen}
    onOpenTerminalInTab={onOpenTerminalInTab} onOpenScope={onOpenScope} search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.5}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect }} />);

  const scopes = within(screen.getByRole("region", { name: "Sidebar scopes" }));
  fireEvent.click(scopes.getByRole("button", { name: "Expand CI" }));
  const space = scopes.getByRole("button", { name: "Build" });
  expect(scopes.queryByRole("button", { name: "Open Build in tab" })).toBeNull();
  expect(scopes.queryByRole("button", { name: /Unit tests/ })).toBeNull();
  space.focus();
  fireEvent.keyDown(space, { key: "ArrowRight" });
  fireEvent.keyDown(space, { key: "ArrowRight" });
  const tab = scopes.getByRole("button", { name: /Unit tests/ });
  expect(tab).toHaveFocus();
  fireEvent.click(tab);
  expect(onOpenTerminalInTab).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "session", computerId: "ssh:ci",
    session: expect.objectContaining({ id: "ci/t7", title: "Unit tests" }),
  }));
  expect(onSelect).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.keyDown(tab, { key: "ArrowLeft" });
  expect(space).toHaveFocus();
});

it("uses separate scope actions and keeps keyboard focus through collapse and resize", () => {
  const local = { id: "local", label: "Laptop", kind: "local", connection: "connected", projects: [] } as const;
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
    computers: [{ ...local, terminals: [], spaces: [{ id: "focus", name: "Factory" }] }], now: 0,
  }, STUDIO_SIDEBAR_ALL);
  const onSelect = vi.fn();
  const onOpenScope = vi.fn();
  const onPinScope = vi.fn();
  const onSplitChange = vi.fn();
  render(<StudioSidebar
    computers={[local]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.8} onSplitChange={onSplitChange}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect, onPinScope }} onOpenScope={onOpenScope}
  />);
  const scopes = within(screen.getByRole("region", { name: "Sidebar scopes" }));
  const all = scopes.getByRole("button", { name: "All" });
  const laptop = scopes.getByRole("button", { name: "Laptop" });
  all.focus();
  fireEvent.keyDown(all, { key: "ArrowDown" });
  expect(laptop).toHaveFocus();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(scopes.getByRole("button", { name: "Pin Laptop" }));
  fireEvent.click(scopes.getByRole("button", { name: "Open Laptop in tab" }));
  expect(onPinScope).toHaveBeenCalledExactlyOnceWith({ kind: "computer", id: "local" }, true);
  expect(onOpenScope).toHaveBeenCalledExactlyOnceWith({ kind: "computer", id: "local" });
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(scopes.getByRole("button", { name: "Expand Laptop" }));
  const disclosure = scopes.getByRole("button", { name: "Collapse Laptop" });
  fireEvent.click(disclosure);
  expect(onSelect).not.toHaveBeenCalled();
  expect(scopes.queryByRole("button", { name: "Factory" })).toBeNull();
  fireEvent.click(laptop);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({ kind: "computer", id: "local" });
  expect(scopes.queryByRole("button", { name: "Factory" })).toBeNull();
  fireEvent.click(scopes.getByRole("button", { name: "Expand Laptop" }));
  const space = scopes.getByRole("button", { name: "Factory" });
  space.focus();
  fireEvent.keyDown(space, { key: "ArrowLeft" });
  expect(laptop).toHaveFocus();
  fireEvent.keyDown(laptop, { key: "ArrowLeft" });
  expect(laptop).toHaveFocus();
  expect(scopes.queryByRole("button", { name: "Factory" })).toBeNull();
  const separator = screen.getByRole("separator", { name: "Resize scopes pane" });
  separator.focus();
  fireEvent.keyDown(separator, { key: "ArrowDown" });
  expect(onSplitChange).toHaveBeenLastCalledWith(0.8);
  expect(separator).toHaveFocus();
});

it("opens the same real Space tab from Pinned and both computers", () => {
  const space = { id: "owner-space", name: "Release", pinned: true };
  const makeComputer = (id: string, label: string) => ({
    id, label, kind: "matrix" as const, connection: "connected" as const, projects: [], terminals: [], spaces: [space],
  });
  const computers = [makeComputer("computer:main", "Main"), makeComputer("computer:build", "Build")];
  const sources = { ownerSpaces: { spaces: [space] }, computers, now: 0 };
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, STUDIO_SIDEBAR_ALL);
  const scopeOpener = studioScopeOpener(sources);
  const tabs: StudioTabRef[] = [];
  const unbind = studioHost.bind({ openTab: (ref) => { tabs.push(ref); }, openSettings: vi.fn() });
  try {
    render(<StudioSidebar
      computers={computers} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
      search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.5}
      v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn() }}
      onOpenScope={scopeOpener.open} canOpenScope={scopeOpener.canOpen}
    />);
    fireEvent.click(screen.getByRole("button", { name: "Expand Main" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Build" }));
    const actions = screen.getAllByRole("button", { name: "Open Release in tab" });
    expect(actions).toHaveLength(3);
    actions.forEach((action) => fireEvent.click(action));
    expect(tabs).toHaveLength(3);
    expect(new Set(tabs.map(studioTabKey)).size).toBe(1);
    expect(tabs[0]).toMatchObject({ kind: "builtin", computerId: "local", path: "__space__" });
  } finally {
    unbind();
  }
});

it("retains a separate sign-in entry and account-free terminal copy when Chat is unavailable", () => {
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, { computers: [], now: 0 }, STUDIO_SIDEBAR_ALL);
  const onSignIn = vi.fn();
  const onAddComputer = vi.fn();
  render(<StudioSidebar
    computers={[]} rows={model.rows} signedIn={false} selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.5}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn() }}
    onSignIn={onSignIn} onAddComputer={onAddComputer} onNew={vi.fn()}
  />);
  expect(screen.getByText("Agents · 0")).toBeVisible();
  expect(screen.getByText("No agents here yet")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Add a computer" }));
  expect(onAddComputer).toHaveBeenCalledOnce();
  expect(onSignIn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(onSignIn).toHaveBeenCalledOnce();
});

it("offers the existing scoped New action on an SSH computer without a menu or chooser", () => {
  const laptop = { id: "local", label: "Laptop", kind: "local", connection: "connected", projects: [] } as const;
  const ssh = { ...laptop, id: "ssh:build", label: "Build", kind: "ssh" } as const;
  const computers = [laptop, ssh];
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
    computers: computers.map((computer) => ({ ...computer, terminals: [] })), now: 0,
  }, STUDIO_SIDEBAR_ALL);
  const onNewInComputer = vi.fn();
  const onSelect = vi.fn();
  render(<StudioSidebar
    computers={computers} rows={model.rows} signedIn={false} selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.5}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect }}
    onNewInComputer={onNewInComputer}
  />);
  fireEvent.click(screen.getByRole("button", { name: "New terminal on Build" }));
  expect(onNewInComputer).toHaveBeenCalledExactlyOnceWith("ssh:build");
  expect(onSelect).not.toHaveBeenCalled();
});
