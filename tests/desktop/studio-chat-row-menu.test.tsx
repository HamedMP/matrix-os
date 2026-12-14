// @vitest-environment jsdom
// Outcome (Figma L10.1 `3186:141825`, Electron Studio): Library Sessions lists this computer's chats, and
// right-clicking one shows Rename · Pin · Move to project › · Fork · Share… | Archive · Delete, each running the
// Electron chat action through the canonical chat client.
// Faults detected: no chat rows (nothing to right-click), entries out of Figma order, Archive drawn red, a pinned chat
// offered Pin, Delete without its confirmation or removed before the server confirms, moving/archiving/deleting a
// running chat, a Move submenu that moves to the current project, Rename/Share that open nothing, a menu that acts on
// the master chat or on another computer's row, and a stale Delete confirmation that deletes through another computer.
// Figma 3186:141945 follow-up: a read toggle Figma does not have, Rename ↵ / Delete ⌫ hints missing or not per platform,
// and a menu Backspace that deletes without the confirmation, acts while the menu is closed or reaches the page.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { librarySessions } from "./library-sessions-fixture";
import type { CanonicalChatNavigationResponse } from "@matrix-os/contracts";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", () => ({
  TabPane: ({ tab }: { tab: { title: string } }) => <div data-testid="pane">{tab.title}<textarea aria-label={`${tab.title} draft`} /></div>,
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

/** Recent: the sidebar drops idle chats untouched for a week (slice 1b). */
const recent = () => new Date(Date.now() - 5 * 60_000).toISOString();

function item(id: string, title: string, options: { pinned?: boolean; running?: boolean; projectId?: string } = {}) {
  return {
    chat: { id, title, titleVersion: 1, revision: 3, lifecycle: "active", attention: "none", messageCount: 2, createdAt: recent(), updatedAt: recent(),
      userState: { readThroughSeq: 0, pinned: options.pinned ?? false, muted: false } },
    readState: { version: 1, unread: false, markedUnread: false, latestIncomingSeq: 4, readThroughSeq: 4 },
    classification: { kind: "ordinary" }, persistence: "personal",
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.running ? { activeRun: { runId: "run_1", turnId: "cturn_1", status: "running" } } : {}),
  };
}

const defaultNavigation = async (): Promise<CanonicalChatNavigationResponse> => ({ version: 1, truncated: false, items: [
  item("chat_week", "Plan my week", { projectId: "proj_home" }), item("chat_pinned", "Pinned notes", { pinned: true }), item("chat_busy", "Long build", { running: true }),
] }) as unknown as CanonicalChatNavigationResponse;
const client = {
  navigation: vi.fn(defaultNavigation),
  updateUserState: vi.fn(async (id: string, input: { pinned: boolean }) => ({ ...item(id, "x", { pinned: input.pinned }), chat: { ...item(id, "Plan my week", { pinned: input.pinned }).chat, revision: 4 } })),
  updateLifecycle: vi.fn(async (id: string) => ({ ...item(id, "Plan my week"), chat: { ...item(id, "Plan my week").chat, revision: 4, lifecycle: "archived" } })),
  delete: vi.fn(async (id: string) => ({ chatId: id, deletedAt: "2026-12-01T01:00:00Z" })),
  updateReadState: vi.fn(async (id: string) => ({ ...item(id, "Plan my week"), readState: { version: 2, unread: true, markedUnread: true, latestIncomingSeq: 4, readThroughSeq: 4 } })),
  updateProject: vi.fn(async (id: string, input: { projectId: string }) => ({ ...item(id, "Plan my week", { projectId: input.projectId }), chat: { ...item(id, "Plan my week").chat, revision: 4 } })),
};
let replacementClient: typeof client | null = null;
vi.mock("@desktop/renderer/src/lib/canonical-chat-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createCanonicalChatClient: () => replacementClient ?? client,
}));
const fork = vi.fn();
const masterList = vi.fn(async (): Promise<Array<{ scope: "global"; record: { chat: { id: string } } }>> => []);
const masterClient = { ensureMaster: vi.fn(async () => undefined), listMasters: masterList };
vi.mock("@matrix-os/ui", async (importOriginal) => ({ ...(await importOriginal<object>()), createWs5ChatClient: () => masterClient }));
vi.mock("@desktop/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
vi.mock("@desktop/renderer/src/features/chat/use-desktop-row-fork", () => ({
  useDesktopRowFork: (_api: unknown, open: (record: { chat: { id: string; title: string } }) => void) => ({
    error: null,
    fork: (record: { chat: { id: string } }) => { fork(record.chat.id); open({ chat: { id: "chat_forked", title: "Plan my week (fork)" } }); },
  }),
}));

import { clearChatNavigationScopes, takeChatActionRequest } from "@matrix-os/ui";
import { buildRowMenu, RegistryRowMenu, sidebarRowMenus } from "@matrix-os/ui/studio";
import { useDesktopStudioChats } from "@desktop/renderer/src/features/studio/desktop-studio-chats";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useBoard } from "@desktop/renderer/src/stores/board";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";

function fixtureApi() {
  const api = { baseUrl: "https://fixture.invalid", forRuntime: () => api, forSession: () => api };
  return api as never;
}

const initialConnection = useConnection.getState();
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("HTTP disabled in synthetic fixture"); }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  useTabs.setState({ tabs: [], activeTabId: null });
  useStudioTabsView.setState({ paletteOpen: false });
  useBoard.setState({ projects: [{ id: "proj_home", slug: "home", name: "home", kind: "scratch" }, { id: "proj_matrix", slug: "matrix-os", name: "matrix-os", kind: "scratch" }] });
  useConnection.setState({ status: "signed-in", userId: "user_studio", platformHost: "https://platform.test", runtimeSlot: "primary", authGeneration: 1, api: fixtureApi() });
  for (const fn of Object.values(client)) fn.mockClear();
  client.navigation.mockImplementation(defaultNavigation);
  replacementClient = null;
  fork.mockClear();
  masterList.mockResolvedValue([]);
});
afterEach(() => { cleanup(); clearChatNavigationScopes(); useConnection.setState(initialConnection); });

async function openRowMenu(title: string) {
  const row = await librarySessions().findByRole("button", { name: new RegExp(title) });
  fireEvent.keyDown(row, { key: "F10", shiftKey: true });
  return screen.findByRole("menu");
}
const labels = (menu: HTMLElement) => within(menu).getAllByRole("menuitem").map((entry) => entry.querySelector(".st-lib-menu-item-label, .st-menu-item-label")?.textContent);
const entry = (menu: HTMLElement, name: string) => within(menu).getByRole("menuitem", { name: new RegExp(`^${name}`) });
/** The key hint each entry shows, by label (only entries that show one). */
const hints = (menu: HTMLElement) => Object.fromEntries(within(menu).getAllByRole("menuitem").flatMap((item) => {
  const hint = item.querySelector("kbd, .st-menu-item-shortcut")?.textContent;
  return hint ? [[item.querySelector(".st-lib-menu-item-label, .st-menu-item-label")?.textContent, hint]] : [];
}));
/** The active tab is the Chat tab showing this chat. */
const chatTab = (chatId: string) => useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId && (tab.kind === "chat" || tab.kind === "work" && tab.workRoute === "chat") && tab.chatId === chatId);

describe("Electron Studio chat row menu (L10.1)", () => {
  it("the first menu after a StrictMode mount still runs its chat action", async () => {
    render(<React.StrictMode><DesktopStudioRoot onViewChange={vi.fn()} /></React.StrictMode>);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Pin"));
    await waitFor(() => expect(client.updateUserState).toHaveBeenCalledWith("chat_week", { pinned: true }));
  });

  it("unmounting an older host does not clear a replacement host's actions", async () => {
    // Two Studio roots cannot mount at once (their shell banners register once), so the hosts here are the chat hook.
    function MenuHost({ api }: { api: object }) {
      const { chats, dialog } = useDesktopStudioChats({ computerId: "computer:primary", api: api as never, runtimeSlot: "primary", authGeneration: 1,
        projects: [], openChat: vi.fn(), closeChatTabs: vi.fn() });
      const chat = chats.find((row) => row.id === "chat_week");
      return <>{dialog}{chat ? <RegistryRowMenu isFlagOn={() => true} row={{ type: "chat", key: "chat:chat_week", depth: 1, pinned: false, chat }}>
        <button role="treeitem">Plan my week</button>
      </RegistryRowMenu> : null}</>;
    }
    const older = render(<MenuHost api={{}} />);
    await screen.findByRole("treeitem", { name: /Plan my week/ });
    const nextPin = vi.fn(async (id: string, input: { pinned: boolean }) => ({ ...item(id, "Plan my week", input), chat: { ...item(id, "Plan my week", input).chat, revision: 4 } }));
    replacementClient = { ...client, updateUserState: nextPin };
    const replacement = render(<MenuHost api={{}} />);
    await within(replacement.container).findByRole("treeitem", { name: /Plan my week/ });
    older.unmount();
    fireEvent.keyDown(screen.getByRole("treeitem", { name: /Plan my week/ }), { key: "F10", shiftKey: true });
    fireEvent.click(entry(await screen.findByRole("menu"), "Pin"));
    await waitFor(() => expect(nextPin).toHaveBeenCalledWith("chat_week", { pinned: true }));
    expect(client.updateUserState).not.toHaveBeenCalled();
  });

  it("the master chat stays a tab, never a row, and the chat entries never act on it", async () => {
    masterList.mockResolvedValue([{ scope: "global", record: { chat: { id: "chat_global" } } }]);
    client.navigation.mockResolvedValue({ version: 1, truncated: false, items: [item("chat_global", "Global master"), item("chat_week", "Plan my week")] } as unknown as CanonicalChatNavigationResponse);
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    await waitFor(() => expect(useTabs.getState().tabs[0]?.chatId).toBe("chat_global"));
    await librarySessions().findByRole("button", { name: /Plan my week/ });
    expect(librarySessions().queryByRole("button", { name: /Global master/ })).toBeNull();
    // A stale or forged context for the master chat finds no entry to run.
    const ctx = { rowKind: "chat" as const, id: "chat_global", ref: { kind: "chat" as const, computerId: "computer:primary", chatId: "chat_global" } };
    expect(buildRowMenu(ctx, sidebarRowMenus.list(), () => true)).toEqual([]);
    act(() => sidebarRowMenus.get("chat.delete")?.run?.(ctx));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // An ordinary row still opens its own chat.
    fireEvent.click(librarySessions().getByRole("button", { name: /Plan my week/ }));
    expect(chatTab("chat_week")).toBeDefined();
  });

  it("a chat row of another computer gets no chat entries from this computer", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    await librarySessions().findByRole("button", { name: /Plan my week/ });
    const ctx = { rowKind: "chat" as const, id: "chat_week", ref: { kind: "chat" as const, computerId: "computer:build-server", chatId: "chat_week" } };
    expect(buildRowMenu(ctx, sidebarRowMenus.list(), () => true)).toEqual([]);
  });

  it("lists the computer's chats and shows the Figma entries in order, with only Delete red and no read toggle", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const menu = await openRowMenu("Plan my week");
    expect(labels(menu)).toEqual(["Rename", "Pin", "Move to project", "Fork", "Share…", "Archive", "Delete"]);
    expect(entry(menu, "Archive")).not.toHaveAttribute("data-destructive");
    expect(entry(menu, "Delete")).toHaveAttribute("data-destructive", "true");
  });

  it("Rename and Delete show their keys through the shared formatter, per platform", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    let menu = await openRowMenu("Plan my week");
    expect(hints(menu)).toEqual({ Rename: "Enter", Delete: "Backspace" });
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    const mac = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    try {
      menu = await openRowMenu("Plan my week");
      expect(hints(menu)).toEqual({ Rename: "↵", Delete: "⌫" });
    } finally {
      mac.mockRestore();
    }
  });

  it("Backspace in the open menu asks to delete through the confirmation, and never reaches the page", async () => {
    const pageKeys: string[] = [];
    const listen = (event: KeyboardEvent) => { pageKeys.push(event.key); };
    document.addEventListener("keydown", listen);
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const menu = await openRowMenu("Plan my week");
      fireEvent.keyDown(within(menu).getAllByRole("menuitem")[0]!, { key: "Backspace" });
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveAccessibleName("Delete Plan my week?");
      expect(client.delete).not.toHaveBeenCalled();
      expect(pageKeys).not.toContain("Backspace");
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      document.removeEventListener("keydown", listen);
    }
  });

  it("Delete opens the confirmation off macOS; Enter on the focused Rename runs Rename", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.keyDown(await openRowMenu("Plan my week"), { key: "Delete" });
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(client.delete).not.toHaveBeenCalled();
    const rename = entry(await openRowMenu("Plan my week"), "Rename");
    rename.focus();
    fireEvent.keyDown(rename, { key: "Enter" });
    expect(chatTab("chat_week")).toBeDefined();
    expect(takeChatActionRequest("chat_week", "rename")).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Backspace does nothing while the menu is closed, or for a running chat", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.keyDown(await librarySessions().findByRole("button", { name: /Plan my week/ }), { key: "Backspace" });
    fireEvent.keyDown(await openRowMenu("Long build"), { key: "Backspace" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("a chat row opens its chat", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(await librarySessions().findByRole("button",{ name: /Plan my week/ }));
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
    expect(within(screen.getByRole("region", { name: "Sessions", exact: true, hidden: true })).getByRole("button", { name: /Plan my week/, hidden: true })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(client.delete).toHaveBeenCalledWith("chat_week", expect.any(String)));
    await waitFor(() => expect(librarySessions().queryByRole("button", { name: /Plan my week/ })).toBeNull());
  });

  it("a pending A confirmation cannot delete the same chat id through client B", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Delete"));
    const bDelete = vi.fn(async (id: string) => ({ chatId: id, deletedAt: "2026-12-01T01:00:00Z" }));
    replacementClient = { ...client, delete: bDelete };
    act(() => useConnection.setState({ api: fixtureApi(), runtimeSlot: "build-server", authGeneration: 2 }));
    // Exercise a retained confirmation if the host failed to invalidate it.
    const stale = screen.queryByRole("alertdialog");
    if (stale) fireEvent.click(within(stale).getByRole("button", { name: "Delete chat" }));
    await act(async () => undefined);
    expect(bDelete).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("late A success after host replacement preserves B's same-id tab and confirmation", async () => {
    let finishA!: (value: { chatId: string; deletedAt: string }) => void;
    const responseA = new Promise<{ chatId: string; deletedAt: string }>((resolve) => { finishA = resolve; });
    client.delete.mockImplementationOnce(() => responseA);
    const a = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Delete"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete chat" }));
    expect(client.delete).toHaveBeenCalledTimes(1);
    a.unmount();
    const bDelete = vi.fn(async (id: string) => ({ chatId: id, deletedAt: "2026-12-01T01:00:00Z" }));
    replacementClient = { ...client, delete: bDelete };
    act(() => useConnection.setState({ api: fixtureApi(), runtimeSlot: "build-server", authGeneration: 2 }));
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(await librarySessions().findByRole("button", { name: /Plan my week/ }));
    const bTabId = useTabs.getState().activeTabId;
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Delete"));
    const bDialog = await screen.findByRole("alertdialog");
    await act(async () => { finishA({ chatId: "chat_week", deletedAt: "2026-12-01T01:00:00Z" }); await responseA; });
    expect(useTabs.getState().tabs.some((tab) => tab.id === bTabId && tab.chatId === "chat_week")).toBe(true);
    expect(bDialog).toBeInTheDocument();
    expect(within(bDialog).getByRole("button", { name: "Delete chat" })).toBeEnabled();
    expect(bDelete).not.toHaveBeenCalled();
  });

  it("late A success after a connection switch preserves B's same-id tab and confirmation", async () => {
    let finishA!: (value: { chatId: string; deletedAt: string }) => void;
    const responseA = new Promise<{ chatId: string; deletedAt: string }>((resolve) => { finishA = resolve; });
    client.delete.mockImplementationOnce(() => responseA);
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Delete"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete chat" }));
    expect(client.delete).toHaveBeenCalledTimes(1);
    const bDelete = vi.fn(async (id: string) => ({ chatId: id, deletedAt: "2026-12-01T01:00:00Z" }));
    replacementClient = { ...client, delete: bDelete };
    act(() => useConnection.setState({ api: fixtureApi(), runtimeSlot: "build-server", authGeneration: 2 }));
    fireEvent.click(await librarySessions().findByRole("button", { name: /Plan my week/ }));
    const bTabId = useTabs.getState().activeTabId;
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Delete"));
    const bDialog = await screen.findByRole("alertdialog");
    await act(async () => { finishA({ chatId: "chat_week", deletedAt: "2026-12-01T01:00:00Z" }); await responseA; });
    expect(useTabs.getState().tabs.some((tab) => tab.id === bTabId && tab.chatId === "chat_week")).toBe(true);
    // Nonclosable tabs survive in the store even when closeStudioTab hides them.
    expect(useStudioTabsView.getState().hidden).not.toContain(bTabId);
    expect(useTabs.getState().activeTabId).toBe(bTabId);
    expect(bDialog).toBeInTheDocument();
    expect(within(bDialog).getByRole("button", { name: "Delete chat" })).toBeEnabled();
    expect(bDelete).not.toHaveBeenCalled();
  });

  it("Archive archives the chat at its revision and drops the row", async () => {
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(entry(await openRowMenu("Plan my week"), "Archive"));
    await waitFor(() => expect(client.updateLifecycle).toHaveBeenCalledWith("chat_week", { baseRevision: 3, lifecycle: "archived" }));
    await waitFor(() => expect(librarySessions().queryByRole("button",{ name: /Plan my week/ })).toBeNull());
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
