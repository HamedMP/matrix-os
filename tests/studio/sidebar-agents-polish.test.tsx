// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import type { SidebarComputerSource, SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey } from "../../packages/ui/src/studio/model/sidebar-v1";
import { VirtualList } from "../../packages/ui/src/studio/primitives/VirtualList";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";

const now = Date.parse("2026-12-11T12:00:00Z");
const computer = {
  id: "ssh:ci", label: "CI", kind: "ssh", connection: "connected", projects: [],
} as const;
const action = { text: "Reviewing 12 changes", state: "working" } as const;

function fixture(terminals: SidebarComputerSource["terminals"], chats: SidebarSources["chats"] = []): SidebarSources {
  return { now, computers: [{ ...computer, terminals }], chats };
}

function mount(sources: SidebarSources, collapsed: Readonly<Record<string, boolean>> = {}) {
  const onOpen = vi.fn();
  const onToggle = vi.fn();
  const onNewChat = vi.fn();
  const view = (input: SidebarSources) => {
    const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, input, STUDIO_SIDEBAR_ALL, { collapsed });
    return <StudioSidebar computers={[computer]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={onOpen}
      search="" onSearch={vi.fn()} onToggle={onToggle} split={0.45} onNewChat={onNewChat}
      v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn() }} />;
  };
  const { rerender } = render(view(sources));
  return { rerender: (input: SidebarSources) => rerender(view(input)), onOpen, onToggle, onNewChat };
}

afterEach(cleanup);

const pane = () => within(screen.getByRole("tree", { name: "Sessions" }));
const row = (name: RegExp) => pane().getByRole("treeitem", { name });

it("uses verified agent names, retains harness identity, and opens the exact indented worker", () => {
  const { onOpen, onToggle } = mount(fixture([
    { id: "ci/t7", title: "1", workspaceTab: { tabName: "Release owner" }, agentSessionTitle: "Release notes", cwd: "/work/mono",
      foregroundAgent: "claude", status: "working", currentAction: action },
    { id: "ci/t8", title: "2", parentTerminalId: "ci/t7", agentSessionTitle: "Check the release", cwd: "/work/mono",
      foregroundAgent: "codex", status: "needs-you" },
    { id: "ci/t9", title: "3", cwd: "/work/scratchpad", foregroundAgent: "claude", status: "idle" },
    { id: "ci/t10", title: "4", foregroundAgent: "codex", status: "idle" },
  ]));
  const owner = row(/^Release owner,.*Claude/i);
  const worker = row(/^Check the release,.*Codex/i);
  expect(worker).toHaveAttribute("aria-level", "2");
  expect(pane().queryByText(/^[1-4]$/)).toBeNull();
  expect(pane().getByText("scratchpad")).toBeVisible();
  expect(pane().getByText("Agent session")).toBeVisible();
  expect(within(owner).queryByText(/\bclaude\b/i)).toBeNull();
  expect(owner).toHaveAttribute("title", expect.stringMatching(/Claude.*ci\/t7/i));
  expect(owner.closest(".ph-no-capture")).toBeTruthy();

  const disclosure = owner.querySelector(".st-row-chevron")!;
  fireEvent.click(disclosure);
  expect(onToggle).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(worker);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ computerId: "ssh:ci", session: expect.objectContaining({ id: "ci/t8" }) }));
});

it("uses a shared row rhythm and exposes only meaningful status indicators", () => {
  const { onNewChat } = mount(fixture([
    { id: "ci/t1", title: "Idle worker", foregroundAgent: "claude", status: "idle" },
    { id: "ci/t2", title: "Working worker", foregroundAgent: "codex", status: "working", currentAction: action },
    { id: "ci/t3", title: "Waiting worker", foregroundAgent: "codex", status: "needs-you" },
    { id: "ci/t4", title: "Failed worker", foregroundAgent: "codex", status: "failed" },
  ], [{ id: "unread", title: "Unread Chat", status: "done" }]));
  const idle = row(/^Idle worker/);
  const working = row(/^Working worker/);
  const waiting = row(/^Waiting worker/);
  expect(idle.querySelector(".st-status")).toBeNull();
  expect(working.parentElement).toHaveStyle({ height: "40px" });
  expect(idle.parentElement).toHaveStyle({ height: "28px" });
  expect(within(working).getByText(action.text)).toBeVisible();
  expect(within(working).getByRole("img", { name: "Working", exact: true })).toBeVisible();
  expect(within(waiting).getByRole("img", { name: "Needs you", exact: true }).querySelector('circle[fill="none"]')).toBeTruthy();
  expect(within(row(/^Failed worker/)).getByRole("img", { name: "Failed", exact: true })).toBeVisible();
  expect(within(row(/^Unread Chat/)).getByRole("img", { name: "Unread reply", exact: true })).toBeVisible();
  const create = screen.getByRole("button", { name: "New chat", exact: true });
  expect(create).toHaveAttribute("title", "New chat");
  expect(create.querySelector(".lucide-message-square")).toBeTruthy();
  fireEvent.click(create);
  expect(onNewChat).toHaveBeenCalledOnce();
});

it("ranks mixed Chats and agent siblings by attention and recency and preserves the focused ref", () => {
  const sources = fixture([
    { id: "ci/t1", title: "Parent", foregroundAgent: "claude", status: "idle" },
    { id: "ci/t2", title: "Older child", parentTerminalId: "ci/t1", foregroundAgent: "codex", status: "working", updatedAt: "2026-12-11T11:50:00Z" },
    { id: "ci/t3", title: "Newer child", parentTerminalId: "ci/t1", foregroundAgent: "codex", status: "working", updatedAt: "2026-12-11T11:55:00Z" },
    { id: "ci/t4", title: "Recent agent", foregroundAgent: "claude", status: "idle", updatedAt: "2026-12-11T11:59:00Z" },
  ], [
    { id: "recent", title: "Recent Chat", status: "done", updatedAt: "2026-12-11T11:58:00Z" },
    { id: "working", title: "Working Chat", status: "working", updatedAt: "2026-12-11T11:56:00Z" },
    { id: "waiting", title: "Waiting Chat", status: "needs-you", updatedAt: "2026-12-11T10:00:00Z" },
  ]);
  const { onOpen, rerender } = mount(sources);
  expect(pane().getAllByRole("treeitem").map((item) => item.getAttribute("aria-label")?.split(",")[0])).toEqual([
    "Waiting Chat", "Working Chat", "Parent", "Newer child", "Older child", "Recent agent", "Recent Chat",
  ]);
  const focused = row(/^Waiting Chat/);
  fireEvent.focus(focused);
  focused.focus();
  rerender({ ...sources, chats: sources.chats?.map((chat) => chat.id === "waiting" ? { ...chat, status: "idle" } : chat) });
  expect(focused).toHaveFocus();
  expect(focused).toHaveAttribute("tabindex", "0");
  fireEvent.keyDown(focused, { key: "Enter" });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "chat", chat: expect.objectContaining({ id: "waiting" }) }));
});

it("keeps settled completion quiet under Older and uses only verified context for a greeting Chat", () => {
  const { onOpen } = mount(fixture([
    { id: "ci/t1", title: "Done last week", status: "done", foregroundAgent: "claude", updatedAt: "2026-12-01T10:00:00Z" },
  ], [
    { id: "fork", title: "Fork · Hi", status: "idle", git: { branch: "main", checkout: {
      root: "projects/release-checkout", repositoryRoot: "projects/release-checkout", head: "a".repeat(40), githubRepository: null,
    } } },
    { id: "unscoped", title: "Hi", status: "idle" },
  ]), { [`older:${studioSidebarV1ScopeKey(STUDIO_SIDEBAR_ALL)}`]: true });
  expect(row(/^Done last week/).querySelector(".st-status")).toBeNull();
  const fork = row(/^release-checkout/);
  fireEvent.click(fork);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chat: expect.objectContaining({ id: "fork" }) }));
  expect(row(/^Hi,/)).toBeVisible();
});

it("windows mixed row heights at their real offsets", () => {
  render(<VirtualList count={4} rowHeight={28} rowHeights={[28, 40, 28, 40]} initialHeight={25} overscan={0}
    focusIndex={2} label="Mixed rows" renderRow={(index, style) => <div key={index} style={style}>{`Entry ${index}`}</div>} />);
  const list = screen.getByRole("tree", { name: "Mixed rows" });
  expect(within(list).getByText("Entry 0")).toHaveStyle({ top: "0px", height: "28px" });
  expect(within(list).queryByText("Entry 1")).toBeNull();
  fireEvent.scroll(list, { target: { scrollTop: 32 } });
  expect(within(list).getByText("Entry 1")).toHaveStyle({ top: "28px", height: "40px" });
  expect(within(list).queryByText("Entry 2")).toBeNull();
  expect(list).toHaveAttribute("tabindex", "0");
  fireEvent.focus(list);
  expect(within(list).getByText("Entry 2")).toHaveStyle({ top: "68px", height: "28px" });
});
