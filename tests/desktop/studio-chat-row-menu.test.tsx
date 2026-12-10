// @vitest-environment jsdom
// Outcome (Figma L10.1 `3186:141825`, Electron Studio): the Studio sidebar lists this computer's chats under Pinned
// and Chats, and right-clicking one shows Rename · Pin · Move to project › · Fork · Share… | Archive · Delete, each
// running the Electron chat action through the canonical chat client.
// Faults detected: no chat rows (nothing to right-click), entries out of Figma order, Archive drawn red, a pinned chat
// offered Pin, Delete without its confirmation or removed before the server confirms, moving/archiving/deleting a
// running chat, a Move submenu that moves to the current project, Rename/Share that open nothing.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatNavigationResponse } from "@matrix-os/contracts";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", () => ({
  TabPane: ({ tab }: { tab: { title: string } }) => <div data-testid="pane">{tab.title}</div>,
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

function item(id: string, title: string, options: { pinned?: boolean; running?: boolean; projectId?: string } = {}) {
  return {
    chat: { id, title, titleVersion: 1, revision: 3, lifecycle: "active", attention: "none", messageCount: 2, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
      userState: { readThroughSeq: 0, pinned: options.pinned ?? false, muted: false } },
    readState: { version: 1, unread: false, markedUnread: false, latestIncomingSeq: 4, readThroughSeq: 4 },
    classification: { kind: "ordinary" }, persistence: "personal",
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.running ? { activeRun: { runId: "run_1", turnId: "cturn_1", status: "running" } } : {}),
  };
}

const client = {
  navigation: vi.fn(async (): Promise<CanonicalChatNavigationResponse> => ({ version: 1, truncated: false, items: [
    item("chat_week", "Plan my week", { projectId: "proj_home" }), item("chat_pinned", "Pinned notes", { pinned: true }), item("chat_busy", "Long build", { running: true }),
  ] }) as unknown as CanonicalChatNavigationResponse),
  updateUserState: vi.fn(async (id: string, input: { pinned: boolean }) => ({ ...item(id, "x", { pinned: input.pinned }), chat: { ...item(id, "Plan my week", { pinned: input.pinned }).chat, revision: 4 } })),
  updateLifecycle: vi.fn(async (id: string) => ({ ...item(id, "Plan my week"), chat: { ...item(id, "Plan my week").chat, revision: 4, lifecycle: "archived" } })),
  delete: vi.fn(async (id: string) => ({ chatId: id, deletedAt: "2026-12-01T01:00:00Z" })),
  updateReadState: vi.fn(async (id: string) => ({ ...item(id, "Plan my week"), readState: { version: 2, unread: true, markedUnread: true, latestIncomingSeq: 4, readThroughSeq: 4 } })),
  updateProject: vi.fn(async (id: string, input: { projectId: string }) => ({ ...item(id, "Plan my week", { projectId: input.projectId }), chat: { ...item(id, "Plan my week").chat, revision: 4 } })),
};
vi.mock("@desktop/renderer/src/lib/canonical-chat-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createCanonicalChatClient: () => client,
}));
const fork = vi.fn();
vi.mock("@desktop/renderer/src/features/chat/use-desktop-row-fork", () => ({
  useDesktopRowFork: (_api: unknown, open: (record: { chat: { id: string; title: string } }) => void) => ({
    error: null,
    fork: (record: { chat: { id: string } }) => { fork(record.chat.id); open({ chat: { id: "chat_forked", title: "Plan my week (fork)" } }); },
  }),
}));

import { clearChatNavigationScopes, takeChatActionRequest } from "@matrix-os/ui";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useBoard } from "@desktop/renderer/src/stores/board";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";

const initialConnection = useConnection.getState();
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  useTabs.setState({ tabs: [], activeTabId: null });
  useStudioTabsView.setState({ paletteOpen: false });
  useBoard.setState({ projects: [{ id: "proj_home", slug: "home", name: "home", kind: "scratch" }, { id: "proj_matrix", slug: "matrix-os", name: "matrix-os", kind: "scratch" }] });
  useConnection.setState({ status: "signed-in", userId: "user_studio", platformHost: "https://platform.test", runtimeSlot: "primary", authGeneration: 1, api: {} as never });
  for (const fn of Object.values(client)) fn.mockClear();
  fork.mockClear();
});
afterEach(() => { cleanup(); clearChatNavigationScopes(); useConnection.setState(initialConnection); });

async function openRowMenu(title: string) {
  const row = await screen.findByRole("treeitem",{ name: new RegExp(title) });
  fireEvent.keyDown(row, { key: "F10", shiftKey: true });
  return screen.findByRole("menu");
}
const labels = (menu: HTMLElement) => within(menu).getAllByRole("menuitem").map((entry) => entry.querySelector(".st-menu-item-label")?.textContent);
const entry = (menu: HTMLElement, name: string) => within(menu).getByRole("menuitem", { name: new RegExp(`^${name}`) });
/** The active tab is the Chat tab showing this chat. */
const chatTab = (chatId: string) => useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId && tab.kind === "work" && tab.workRoute === "chat" && tab.chatId === chatId);

describe("Electron Studio chat row menu (L10.1)", () => {
  it("lists the computer's chats and shows the Figma entries in order, with only Delete red", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const menu = await openRowMenu("Plan my week");
    expect(labels(menu)).toEqual(["Rename", "Pin", "Move to project", "Mark as unread", "Fork", "Share…", "Archive", "Delete"]);
    expect(entry(menu, "Archive")).not.toHaveAttribute("data-destructive");
    expect(entry(menu, "Delete")).toHaveAttribute("data-destructive", "true");
  });

  it("a chat row opens its chat", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole("treeitem",{ name: /Plan my week/ }));
    expect(chatTab("chat_week")).toBeDefined();
  });

  it("a pinned chat offers Unpin, which unpins it on the server", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const menu = await openRowMenu("Pinned notes");
    expect(labels(menu)).toContain("Unpin");
    expect(labels(menu)).not.toContain("Pin");
    fireEvent.click(entry(menu, "Unpin"));
    expect(client.updateUserState).toHaveBeenCalledWith("chat_pinned", { pinned: false });
  });

  it("Move to project lists the projects with the current one disabled, and moves the chat", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const menu = await openRowMenu("Plan my week");
    const trigger = entry(menu, "Move to project");
    trigger.focus();
    // Fault: the key also reached the sidebar tree through the menu's portal and moved its focus, closing the menu.
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    await screen.findByRole("menuitem", { name: "matrix-os" });
    const submenu = screen.getAllByRole("menu").at(-1)!;
    expect(labels(submenu)).toEqual(["home", "matrix-os", "New project"]);
    expect(entry(submenu, "home")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(entry(submenu, "matrix-os"));
    await waitFor(() => expect(client.updateProject).toHaveBeenCalledWith("chat_week", { baseRevision: 3, projectId: "proj_matrix" }));
  });

  it("a running chat greys Move, Archive and Delete, which do nothing", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const menu = await openRowMenu("Long build");
    for (const name of ["Move to project", "Archive", "Delete"]) expect(entry(menu, name)).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(entry(menu, "Archive"));
    expect(client.updateLifecycle).not.toHaveBeenCalled();
  });

  it("Delete asks first, deletes on confirm, and only then drops the row", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Delete"));
    const dialog = await screen.findByRole("alertdialog");
    expect(client.delete).not.toHaveBeenCalled();
    // The modal dialog hides the sidebar from the accessibility tree; the row is still there.
    expect(screen.getByRole("treeitem", { name: /Plan my week/, hidden: true })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(client.delete).toHaveBeenCalledWith("chat_week", expect.any(String)));
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: /Plan my week/ })).toBeNull());
  });

  it("Archive archives the chat at its revision and drops the row", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Archive"));
    await waitFor(() => expect(client.updateLifecycle).toHaveBeenCalledWith("chat_week", { baseRevision: 3, lifecycle: "archived" }));
    await waitFor(() => expect(screen.queryByRole("treeitem",{ name: /Plan my week/ })).toBeNull());
  });

  it("Mark as unread updates the chat's read state", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Mark as unread"));
    await waitFor(() => expect(client.updateReadState).toHaveBeenCalledWith("chat_week", { type: "mark_unread" }));
  });

  it("Fork forks the chat and opens the fork", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Fork"));
    expect(fork).toHaveBeenCalledWith("chat_week");
    expect(chatTab("chat_forked")).toBeDefined();
  });

  it("Rename and Share open the chat and hand the action to its header", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Rename"));
    expect(chatTab("chat_week")).toBeDefined();
    expect(takeChatActionRequest("chat_week", "rename")).toBe(true);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Share…"));
    expect(takeChatActionRequest("chat_week", "share")).toBe(true);
  });
});
