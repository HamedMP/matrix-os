// @vitest-environment jsdom
// Outcome (Figma L10.1 `3186:141825`, Web Studio): right-clicking a chat row in the Studio sidebar shows
// Rename · Pin · Move to project › · Fork · Share… | Archive · Delete, and each entry runs the Web chat action.
// Faults detected: no menu on chat rows, entries out of Figma order, Archive drawn red, a pinned chat offered Pin,
// Delete without its confirmation (or clearing before the server confirms), moving/archiving/deleting a running
// chat, a Move submenu that moves to the current project, Rename/Share that open nothing.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

vi.mock("@/components/Desktop", () => ({ Desktop: () => <div data-testid="web-desktop" /> }));
vi.mock("@/components/studio/WebTabSurfaces", () => ({ WebTabSurface: ({ win }: { win: { path: string } }) => <div data-testid="surface">{win.path}</div> }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => undefined }));
vi.mock("@/components/studio/use-web-studio-terminals", () => ({
  useWebStudioTerminals: () => ({ sessions: [], projects: [], failed: false, refresh: () => undefined }),
  openWebTerminalRef: vi.fn(),
  openNewWebTerminal: vi.fn(),
}));
vi.mock("@/hooks/useWebRuntimeComputerId", () => ({ useWebRuntimeComputerId: () => "computer:primary" }));
vi.mock("@clerk/nextjs", async (importOriginal) => ({ ...(await importOriginal<object>()), useAuth: () => ({ userId: "user_web", sessionId: "sess_web" }) }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));
// The owner's projects on this computer (GET /api/projects): one project the chat is already in, one other.
vi.mock("@/components/chat/web-projects", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWebProjects: () => ({ identity: "scope", loading: false, error: false, retry: () => undefined, projects: [
    { id: "proj_home", slug: "home", name: "home" }, { id: "proj_matrix", slug: "matrix-os", name: "matrix-os" },
  ] }),
}));
const fork = vi.fn(async (_chatId: string, _input: { clientRequestId: string }) => ({ record: { chat: { id: "chat_forked" } } }));
vi.mock("@/components/chat/web-ws5-chat-client", () => ({ webWs5ChatClient: () => ({ fork }) }));
vi.mock("@/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

let WebViewHost: typeof import("../../shell/src/components/studio/WebViewHost").WebViewHost;
let useWebStudioShell: typeof import("../../shell/src/stores/studio/studio-shell").useWebStudioShell;
let useWindowManager: typeof import("../../shell/src/hooks/useWindowManager").useWindowManager;
let takeChatActionRequest: typeof import("@matrix-os/ui").takeChatActionRequest;

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
  ({ WebViewHost } = await import("../../shell/src/components/studio/WebViewHost"));
  ({ useWebStudioShell } = await import("../../shell/src/stores/studio/studio-shell"));
  ({ useWindowManager } = await import("../../shell/src/hooks/useWindowManager"));
  ({ takeChatActionRequest } = await import("@matrix-os/ui"));
  (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // Focus moves happen at once, so a key that also moved the sidebar's focus would close the menu here too.
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  localStorage.clear();
  useWebStudioShell.setState({ active: true, lastNonStudioView: "desktop" });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
  fork.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function record(id: string, title: string, options: { pinned?: boolean; running?: boolean; projectId?: string; unread?: boolean } = {}) {
  return {
    chat: { id, title, titleVersion: 1, revision: 3, lifecycle: "active", attention: "none", messageCount: 2, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
      userState: { readThroughSeq: 0, pinned: options.pinned ?? false, muted: false } },
    readState: { version: 1, unread: options.unread ?? false, markedUnread: false, latestIncomingSeq: 4, readThroughSeq: 4 },
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.running ? { activeRun: { runId: "run_1", status: "running" } } : {}),
  };
}

function chatState() {
  const conversations = [
    { id: "chat_week", preview: "Plan my week", messageCount: 2, createdAt: 1, updatedAt: 3, canonicalRecord: record("chat_week", "Plan my week", { projectId: "proj_home" }) },
    { id: "chat_pinned", preview: "Pinned notes", messageCount: 2, createdAt: 1, updatedAt: 2, canonicalRecord: record("chat_pinned", "Pinned notes", { pinned: true }) },
    { id: "chat_busy", preview: "Long build", messageCount: 2, createdAt: 1, updatedAt: 1, canonicalRecord: record("chat_busy", "Long build", { running: true }) },
  ];
  const state = {
    conversations, messages: [], sessionId: undefined, busy: false, currentTool: null, connected: true, queue: [],
    composerDraftRequest: null, requestComposerDraft: vi.fn(), consumeComposerDraft: vi.fn(), submitMessage: vi.fn(), newChat: vi.fn(async () => undefined),
    switchConversation: vi.fn(), abortCurrent: vi.fn(),
    renameConversation: vi.fn(async () => true),
    deleteConversation: vi.fn(async () => true),
    archiveConversation: vi.fn(async (id: string) => ({ chatId: id, revision: 4 })),
    updateReadState: vi.fn(async () => true),
    chatRowActions: { pin: vi.fn(async () => true), move: vi.fn(async () => true) },
  };
  return state as unknown as ChatState & typeof state;
}

/** Opens the row menu of a sidebar chat row the way a keyboard user does (⇧F10 = right-click). */
async function openRowMenu(title: string) {
  const row = screen.getByRole("treeitem", { name: new RegExp(title) });
  fireEvent.keyDown(row, { key: "F10", shiftKey: true });
  return screen.findByRole("menu");
}
const labels = (menu: HTMLElement) => within(menu).getAllByRole("menuitem").map((item) => item.querySelector(".st-menu-item-label")?.textContent);
const item = (menu: HTMLElement, name: string) => within(menu).getByRole("menuitem", { name: new RegExp(`^${name}`) });

describe("Web Studio chat row menu (L10.1)", () => {
  it("shows the Figma entries in order, with only Delete red", async () => {
    render(<WebViewHost chat={chatState()} />);
    const menu = await openRowMenu("Plan my week");
    expect(labels(menu)).toEqual(["Rename", "Pin", "Move to project", "Mark as unread", "Fork", "Share…", "Archive", "Delete"]);
    expect(item(menu, "Archive")).not.toHaveAttribute("data-destructive");
    expect(item(menu, "Delete")).toHaveAttribute("data-destructive", "true");
  });

  it("a pinned chat sits under Pinned and offers Unpin, which unpins it on the server", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    const menu = await openRowMenu("Pinned notes");
    expect(labels(menu)).toContain("Unpin");
    expect(labels(menu)).not.toContain("Pin");
    fireEvent.click(item(menu, "Unpin"));
    expect(chat.chatRowActions.pin).toHaveBeenCalledWith("chat_pinned", false);
  });

  it("Move to project lists the owner's projects with the current one disabled, and moves the chat", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    const menu = await openRowMenu("Plan my week");
    const trigger = item(menu, "Move to project");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    await screen.findByRole("menuitem", { name: "matrix-os" });
    const submenu = screen.getAllByRole("menu").at(-1)!;
    expect(labels(submenu)).toEqual(["home", "matrix-os", "Remove from project"]);
    expect(item(submenu, "home")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(item(submenu, "matrix-os"));
    expect(chat.chatRowActions.move).toHaveBeenCalledWith("chat_week", "proj_matrix");
  });

  it("a running chat greys Move, Archive and Delete, which do nothing", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    const menu = await openRowMenu("Long build");
    for (const name of ["Move to project", "Archive", "Delete"]) expect(item(menu, name)).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(item(menu, "Archive"));
    expect(chat.archiveConversation).not.toHaveBeenCalled();
  });

  it("Delete asks first and deletes only on confirm", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Delete"));
    const dialog = await screen.findByRole("alertdialog");
    expect(chat.deleteConversation).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(chat.deleteConversation).toHaveBeenCalledWith("chat_week"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("Archive archives the chat", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Archive"));
    await waitFor(() => expect(chat.archiveConversation).toHaveBeenCalledWith("chat_week"));
  });

  it("Mark as unread updates the chat's read state", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Mark as unread"));
    expect(chat.updateReadState).toHaveBeenCalledWith("chat_week", { type: "mark_unread" });
  });

  it("Fork forks the whole chat and opens the fork", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Fork"));
    await waitFor(() => expect(chat.switchConversation).toHaveBeenCalledWith("chat_forked"));
    expect(fork).toHaveBeenCalledWith("chat_week", expect.objectContaining({ clientRequestId: expect.any(String) }));
  });

  it("Rename and Share open the chat and hand the action to its header", async () => {
    const chat = chatState();
    render(<WebViewHost chat={chat} />);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Rename"));
    expect(chat.switchConversation).toHaveBeenCalledWith("chat_week");
    expect(useWindowManager.getState().windows.some((win) => win.path === "__chat__")).toBe(true);
    expect(takeChatActionRequest("chat_week", "rename")).toBe(true);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Share…"));
    expect(takeChatActionRequest("chat_week", "share")).toBe(true);
  });
});
