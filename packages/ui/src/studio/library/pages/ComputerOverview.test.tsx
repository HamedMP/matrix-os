// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../model/sidebar-config.js";
import type { SidebarSources } from "../../model/sidebar-model.js";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL, type StudioSidebarV1Scope } from "../../model/sidebar-v1.js";
import { createStudioSpacesController, type StudioSpacesSdk } from "../../shell/studio-spaces.js";
import { LibraryShell } from "../shell/index.js";
import { libraryPageSlots } from "../shell/PageSlots.js";

const populated = "computer:main";
const empty = "computer:empty";
const sources: SidebarSources = {
  now: Date.parse("2026-12-14T12:00:00Z"),
  computers: [
    { id: populated, label: "Main computer", kind: "matrix", connection: "connected",
      projects: [{ id: "matrix", name: "Matrix OS", folder: "projects/matrix" }],
      terminals: [
        { id: "agent-a", title: "Repair sidebar", projectId: "matrix", foregroundAgent: "claude", status: "working" },
        { id: "terminal-a", title: "Run tests", projectId: "matrix", status: "idle" },
        { id: "home", title: "Home shell", status: "idle" },
      ] },
    { id: empty, label: "Build computer", kind: "matrix", connection: "connected", projects: [], terminals: [] },
    { id: "computer:other", label: "Other computer", kind: "matrix", connection: "connected", projects: [], terminals: [] },
  ],
  chats: [
    { id: "review", title: "Review the patch", ref: { kind: "chat", computerId: populated, chatId: "review" }, projectId: "matrix", status: "needs-you", spaceIds: ["024734df-cc23-4f11-bc34-6af90d927d9b"] },
    { id: "other", title: "Unrelated conversation", computerId: "computer:other", status: "working" },
  ],
  ownerSpaces: {
    computers: { [populated]: { kind: "runtime", runtimeSlot: "main" } },
    spaces: [{
      id: "024734df-cc23-4f11-bc34-6af90d927d9b", name: "Release day", pinned: false, revision: 1,
      source: { kind: "created" }, placement: { kind: "computer", computer: { kind: "runtime", runtimeSlot: "main" } },
      color: null, linkedProject: null, updatedAt: "2026-12-14T12:00:00.000Z",
    }, {
      id: "024734df-cc23-4f11-bc34-6af90d927d9c", name: "Unrelated Space", pinned: false, revision: 1,
      source: { kind: "created" }, placement: { kind: "all" },
      color: null, linkedProject: null, updatedAt: "2026-12-14T12:00:00.000Z",
    }],
  },
};

afterEach(cleanup);

async function mountOverview() {
  const launch = vi.fn();
  const open = vi.fn();
  const controller = createStudioSpacesController();
  const ownerSpaces = sources.ownerSpaces!;
  const client: Pick<StudioSpacesSdk, "list"> = { list: async () => ({ spaces: [...ownerSpaces.spaces] }) };
  controller.bind("owner", client as StudioSpacesSdk);
  await controller.refresh();
  const slots = libraryPageSlots({ lastComputerId: populated, onLaunch: launch, spaces: {
    controller, computers: ownerSpaces.computers, facts: [],
  } });

  function Host() {
    const [scope, setScope] = useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
    const [activeId, setActiveId] = useState<string | null>(null);
    const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, scope);
    return <LibraryShell browser model={model} selection={scope} onSelect={setScope}
      tabs={activeId ? [{ id: activeId, title: "Run tests", kind: "terminal",
        computer: { kind: "matrix", name: "Main computer", connection: "connected" } }] : []}
      activeId={activeId} sessionKey={(id) => id} onActivate={setActiveId}
      onOpen={(row) => { open(row); setActiveId(row.key); }}
      onClose={() => setActiveId(null)} onNew={vi.fn()} onNewChat={vi.fn()}
      openScope={vi.fn()} canOpen={() => true} brand={<span>Matrix</span>} rail={null}
      onToggleSidebar={vi.fn()} main={<div>Terminal engine</div>} {...slots} />;
  }

  render(<Host />);
  const select = (name: string) => {
    const computers = within(screen.getByRole("region", { name: "Computers" }));
    fireEvent.click(computers.getByRole("button", { name }));
    return within(screen.getByRole("region", { name: `${name} overview` }));
  };
  return { launch, open, select };
}

it("shows the selected computer's real project sessions, statuses, metrics and side cards", async () => {
  const { select, open } = await mountOverview();
  const overview = select("Main computer");
  for (const name of [/^Agents running\s*1$/, /^Needs attention\s*1$/, /^Project folders\s*1$/, /^Spaces\s*1$/]) {
    expect(overview.getByRole("button", { name })).toBeVisible();
  }
  expect(overview.getByText("Live now", { exact: true })).toBeVisible();
  const group = overview.getByRole("button", { name: "Matrix OS 3" }).parentElement!;
  const live = within(group);
  expect(live.getByText("Repair sidebar")).toBeVisible();
  expect(live.getByText("Claude Code")).toBeVisible();
  expect(live.getByText("Run tests")).toBeVisible();
  expect(live.getByText("Review the patch")).toBeVisible();
  expect(live.getByRole("button", { name: "Working" })).toBeVisible();
  expect(live.getByRole("button", { name: "Needs you" })).toBeVisible();
  expect(live.getByRole("button", { name: "Idle" })).toBeVisible();
  expect(overview.getByText("Home shell")).toBeVisible();
  expect(overview.getByText("No project", { exact: true })).toBeVisible();
  expect(overview.queryByText("Unrelated conversation")).toBeNull();
  expect(overview.getByRole("button", { name: /Release day.*1 tab across 1 computer/ })).toBeVisible();
  expect(overview.queryByText("Unrelated Space")).toBeNull();
  expect(overview.getAllByText("AI accounts", { exact: true }).length).toBeGreaterThan(0);

  fireEvent.click(live.getByRole("button", { name: /^Run tests/ }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ computerId: populated }));
  expect(screen.getByText("Terminal engine")).toBeVisible();

});

it("offers both header and empty-state launches on the selected empty computer", async () => {
  const { select, launch } = await mountOverview();
  select("Main computer");
  const overview = select("Build computer");
  expect(overview.getByRole("button", { name: /^Agents running\s*0$/ })).toBeVisible();
  expect(overview.queryByText("Run tests")).toBeNull();

  const header = within(overview.getByRole("heading", { name: "Build computer" }).parentElement!);
  const emptyState = within(overview.getByRole("heading", { name: "No sessions on this computer" }).parentElement!);
  for (const surface of [header, emptyState]) {
    fireEvent.click(surface.getByRole("button", { name: "New chat" }));
    fireEvent.click(surface.getByRole("button", { name: "New terminal" }));
  }
  expect(launch.mock.calls.map(([kind, target]) => [kind, target.computerId, target.row.scope.id]))
    .toEqual([["chat", empty, empty], ["terminal", empty, empty], ["chat", empty, empty], ["terminal", empty, empty]]);
});
