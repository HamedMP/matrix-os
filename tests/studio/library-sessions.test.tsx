// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioLibrary } from "../../packages/ui/src/studio/shell/StudioLibrary";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";
import { LibraryDirectory } from "../../packages/ui/src/studio/shell/LibraryDirectory";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";

afterEach(cleanup);
it("lists the full inventory with real driver marks, independent of collapsed and clipped sidebar rows", () => {
  const computer = {
    id: "local",
    label: "Laptop",
    kind: "local",
    connection: "connected",
    projects: [{ id: "api", name: "API" }],
    terminals: [{ id: "t", title: "dev", status: "working" }],
  } as const;
  const model = buildStudioSidebarV1(
    DEFAULT_SIDEBAR_CONFIG,
    {
      computers: [computer],
      now: Date.now(),
      chats: Array.from({ length: 12 }, (_, i) => ({
        id: "chat-" + i,
        title: "Plan " + i,
        computerId: "local",
        projectId: "api",
        agent: "claude_code",
        status: i === 11 ? ("needs-you" as const) : ("idle" as const),
        updatedAt: new Date().toISOString(),
      })),
    },
    STUDIO_SIDEBAR_ALL,
  );
  const onOpen = vi.fn(),
    scope = { model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn() };
  render(
    <StudioLibrary
      {...scope}
      tabs={[]}
      activeId={null}
      onActivate={vi.fn()}
      onClose={vi.fn()}
      openScope={vi.fn()}
      canOpen={() => true}
      onOpen={onOpen}
      onNew={vi.fn()}
      onNewChat={vi.fn()}
    >
      <StudioSidebar
        computers={[computer]}
        rows={model.rows}
        signedIn
        selection="all"
        onSelect={vi.fn()}
        onOpen={onOpen}
        search=""
        onSearch={vi.fn()}
        onToggle={vi.fn()}
        split={0.5}
        v1={scope}
      />
      <LibraryDirectory />
    </StudioLibrary>,
  );
  fireEvent.click(screen.getByRole("button", { name: "All sessions" }));
  const page = within(screen.getByRole("region", { name: "All sessions" }));
  expect(page.getByText("13")).toBeTruthy();
  for (const name of ["Session", "Harness", "Active time", "Tokens", "Status"]) expect(page.getByText(name)).toBeTruthy();
  expect(page.getAllByText("Claude Code")).toHaveLength(12);
  expect(page.getByText("Plan 11").closest("button")?.querySelector('[data-herdr-agent="claude"]')).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: /Idle 11/ }));
  expect(page.queryByText("Plan 3")).toBeNull();
  fireEvent.change(page.getByRole("searchbox"), { target: { value: "api claude laptop" } });
  expect(page.getByText("Plan 3")).toBeTruthy();
  expect(page.queryByText("dev")).toBeNull();
  fireEvent.click(page.getByText("Plan 3"));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ chat: expect.objectContaining({ id: "chat-3" }) }));
});
