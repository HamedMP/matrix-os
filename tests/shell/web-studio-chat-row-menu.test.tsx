// @vitest-environment jsdom
// Outcome (Figma L10.1 `3186:141825`, Web Studio): right-clicking a chat row in the Studio sidebar shows
// Rename · Pin · Move to project › · Fork · Share… | Archive · Delete, and each entry runs the Web chat action.
// Faults detected: no menu on chat rows, entries out of Figma order, Archive drawn red, a pinned chat offered Pin,
// Delete without its confirmation (or clearing before the server confirms), moving/archiving/deleting a running
// chat, a Move submenu that moves to the current project, Rename/Share that open nothing, a menu that acts on the
// master chat or on another computer's row, and a stale Delete confirmation that deletes through another computer.
// Figma 3186:141945 follow-up: a read toggle Figma does not have, Rename ↵ / Delete ⌫ hints missing or not per platform,
// and a menu Backspace that deletes without the confirmation, acts while the menu is closed or reaches the page.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

vi.mock("@/components/Desktop", () => ({ Desktop: () => <div data-testid="web-desktop" /> }));
vi.mock("@/components/studio/WebTabSurfaces", () => ({ WebTabSurface: ({ win }: { win: { path: string } }) => <div data-testid="surface">{win.path}{win.path === "__chat__" ? <textarea aria-label="Chat draft" /> : null}</div> }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => true }));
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
// The current host also loads master chats. Preserve the real client's stable
// identity, otherwise an incomplete client causes an endless effect/retry loop.
const masterList = vi.fn(async (): Promise<Array<{ scope: "global"; record: { chat: { id: string } } }>> => []);
const sdkClient = { fork, ensureMaster: vi.fn(async () => undefined), listMasters: masterList };
vi.mock("@/components/chat/web-ws5-chat-client", () => ({ webWs5ChatClient: () => sdkClient }));
vi.mock("@/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));

function render(ui: React.ReactElement, strict = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>, reactStrictMode: strict });
}

let WebViewHost: typeof import("../../shell/src/components/studio/WebViewHost").WebViewHost;
let useWebStudioShell: typeof import("../../shell/src/stores/studio/studio-shell").useWebStudioShell;
let useWindowManager: typeof import("../../shell/src/hooks/useWindowManager").useWindowManager;
let takeChatActionRequest: typeof import("@matrix-os/ui").takeChatActionRequest;
let useWebStudioChatRowMenu: typeof import("../../shell/src/components/studio/web-chat-row-menu").useWebStudioChatRowMenu;
let RegistryRowMenu: typeof import("@matrix-os/ui/studio").RegistryRowMenu;
let sidebarRowMenus: typeof import("@matrix-os/ui/studio").sidebarRowMenus;
let buildRowMenu: typeof import("@matrix-os/ui/studio").buildRowMenu;

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
  ({ WebViewHost } = await import("../../shell/src/components/studio/WebViewHost"));
  ({ useWebStudioShell } = await import("../../shell/src/stores/studio/studio-shell"));
  ({ useWindowManager } = await import("../../shell/src/hooks/useWindowManager"));
  ({ takeChatActionRequest } = await import("@matrix-os/ui"));
  ({ useWebStudioChatRowMenu } = await import("../../shell/src/components/studio/web-chat-row-menu"));
  ({ RegistryRowMenu } = await import("@matrix-os/ui/studio"));
  ({ sidebarRowMenus, buildRowMenu } = await import("@matrix-os/ui/studio"));
  (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("HTTP disabled in synthetic fixture"); }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // Focus moves happen at once, so a key that also moved the sidebar's focus would close the menu here too.
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  localStorage.clear();
  useWebStudioShell.setState({ lastNonStudioView: "desktop" });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
  fork.mockClear();
  masterList.mockResolvedValue([]);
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

/** Minutes ago: the sidebar drops idle chats untouched for a week (slice 1b), so the rows are recent. */
const ago = (minutes: number) => Date.now() - minutes * 60_000;

function chatState() {
  const conversations = [
    { id: "chat_week", preview: "Plan my week", messageCount: 2, createdAt: ago(60), updatedAt: ago(3), canonicalRecord: record("chat_week", "Plan my week", { projectId: "proj_home" }) },
    { id: "chat_pinned", preview: "Pinned notes", messageCount: 2, createdAt: ago(60), updatedAt: ago(4), canonicalRecord: record("chat_pinned", "Pinned notes", { pinned: true }) },
    { id: "chat_busy", preview: "Long build", messageCount: 2, createdAt: ago(60), updatedAt: ago(5), canonicalRecord: record("chat_busy", "Long build", { running: true }) },
  ];
  const state = {
    conversations, messages: [], sessionId: undefined as string | undefined, busy: false, currentTool: null, connected: true, queue: [],
    composerDraftRequest: null, requestComposerDraft: vi.fn(), consumeComposerDraft: vi.fn(), submitMessage: vi.fn(), newChat: vi.fn(async () => undefined),
    switchConversation: vi.fn((id: string): void => { state.sessionId = id; }), abortCurrent: vi.fn(),
    renameConversation: vi.fn(async () => true),
    deleteConversation: vi.fn(async () => true),
    archiveConversation: vi.fn(async (id: string) => ({ chatId: id, revision: 4 })),
    updateReadState: vi.fn(async () => true),
    chatRowActions: { pin: vi.fn(async () => true), move: vi.fn(async () => true) },
  };
  return state as unknown as ChatState & typeof state;
}

function renderStudioChat(chat: ChatState) {
  const view = render(<WebViewHost chat={chat} />);
  fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
  return view;
}

function sessionsPage() {
  if (!screen.queryByRole("region", { name: "Sessions", exact: true })) {
    fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
  }
  return within(screen.getByRole("region", { name: "Sessions", exact: true }));
}

const sessionRow = (title: string) => sessionsPage().getByRole("button", { name: new RegExp(title) });

/** Opens a chat row menu the way a keyboard user does (⇧F10 = right-click). */
async function openRowMenu(title: string) {
  const row = screen.queryByRole("treeitem", { name: new RegExp(title) }) ?? sessionRow(title);
  fireEvent.keyDown(row, { key: "F10", shiftKey: true });
  return screen.findByRole("menu");
}
const labels = (menu: HTMLElement) => within(menu).getAllByRole("menuitem").map((item) => item.querySelector(".st-lib-menu-item-label")?.textContent);
const item = (menu: HTMLElement, name: string) => within(menu).getByRole("menuitem", { name: new RegExp(`^${name}`) });
/** The key hint each entry shows, by label (only entries that show one). */
const hints = (menu: HTMLElement) => Object.fromEntries(within(menu).getAllByRole("menuitem").flatMap((entry) => {
  const hint = entry.querySelector("kbd")?.textContent;
  return hint ? [[entry.querySelector(".st-lib-menu-item-label")?.textContent, hint]] : [];
}));

describe("Web Studio chat row menu (L10.1)", () => {
  it("the first menu after a StrictMode mount still runs its chat action", async () => {
    const chat = chatState();
    // Keep this boundary free of unrelated async master/navigation updates, which
    // could accidentally rebind the host and mask StrictMode's effect replay.
    function StrictMenuHost() {
      const dialog = useWebStudioChatRowMenu({ chat, computerId: "computer:primary", openChat: vi.fn() });
      return <>{dialog}<RegistryRowMenu isFlagOn={() => true} row={{ type: "chat", key: "chat:chat_week", depth: 1, pinned: false,
        chat: { id: "chat_week", title: "Plan my week", status: "idle", ref: { kind: "chat", computerId: "computer:primary", chatId: "chat_week" } } }}>
        <button role="treeitem">Plan my week</button>
      </RegistryRowMenu></>;
    }
    render(<StrictMenuHost />, true);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Pin"));
    expect(chat.chatRowActions.pin).toHaveBeenCalledWith("chat_week", true);
  });

  it("replacement actions survive older hook cleanup without a host rerender", async () => {
    const oldChat = chatState();
    const nextChat = chatState();
    function MenuHost({ chat }: { chat: ReturnType<typeof chatState> }) {
      const dialog = useWebStudioChatRowMenu({ chat, computerId: "computer:primary", openChat: vi.fn() });
      return <>{dialog}<RegistryRowMenu isFlagOn={() => true} row={{ type: "chat", key: "chat:chat_week", depth: 1, pinned: false,
        chat: { id: "chat_week", title: "Plan my week", status: "idle", ref: { kind: "chat", computerId: "computer:primary", chatId: "chat_week" } } }}>
        <button role="treeitem">Plan my week</button>
      </RegistryRowMenu></>;
    }
    const older = render(<MenuHost chat={oldChat} />);
    render(<MenuHost chat={nextChat} />);
    older.unmount();
    fireEvent.click(item(await openRowMenu("Plan my week"), "Pin"));
    expect(nextChat.chatRowActions.pin).toHaveBeenCalledWith("chat_week", true);
    expect(oldChat.chatRowActions.pin).not.toHaveBeenCalled();
  });

  it("the master chat stays a tab, never a row, and the chat entries never act on it", async () => {
    masterList.mockResolvedValue([{ scope: "global", record: { chat: { id: "chat_global" } } }]);
    const chat = Object.assign(chatState(), { navigationFresh: true });
    chat.conversations.push({ id: "chat_global", preview: "Global master", messageCount: 0, createdAt: ago(60), updatedAt: ago(1), canonicalRecord: record("chat_global", "Global master") });
    renderStudioChat(chat);
    await waitFor(() => expect(chat.switchConversation).toHaveBeenCalledWith("chat_global"));
    expect(await screen.findByRole("tab", { name: /Matrix · global/ })).toBeInTheDocument();
    expect(sessionsPage().queryByRole("button", { name: /Global master/ })).toBeNull();
    // A stale or forged context for the master chat finds no entry to run.
    const ctx = { rowKind: "chat" as const, id: "chat_global", ref: { kind: "chat" as const, computerId: "computer:primary", chatId: "chat_global" } };
    const entries = buildRowMenu(ctx, sidebarRowMenus.list(), () => true).flatMap((section) => section.items);
    expect(entries).toEqual([]);
    act(() => sidebarRowMenus.get("chat.delete")?.run?.(ctx));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // An ordinary row still opens its own chat.
    fireEvent.click(sessionRow("Plan my week"));
    expect(chat.switchConversation).toHaveBeenLastCalledWith("chat_week");
  });

  it("a chat row of another computer gets no chat entries from this computer", async () => {
    renderStudioChat(chatState());
    await sessionsPage().findByRole("button", { name: /Plan my week/ });
    const ctx = { rowKind: "chat" as const, id: "chat_week", ref: { kind: "chat" as const, computerId: "computer:build-server", chatId: "chat_week" } };
    expect(buildRowMenu(ctx, sidebarRowMenus.list(), () => true)).toEqual([]);
  });

  it("shows the Figma entries in order, with only Delete red and no read toggle", async () => {
    renderStudioChat(chatState());
    const menu = await openRowMenu("Plan my week");
    expect(labels(menu)).toEqual(["Rename", "Pin", "Move to project", "Fork", "Share…", "Archive", "Delete"]);
    expect(item(menu, "Archive")).not.toHaveAttribute("data-destructive");
    expect(item(menu, "Delete")).toHaveAttribute("data-destructive", "true");
  });

  it("Rename and Delete show their keys through the shared formatter, per platform", async () => {
    renderStudioChat(chatState());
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
    const chat = chatState();
    const pageKeys: string[] = [];
    const listen = (event: KeyboardEvent) => { pageKeys.push(event.key); };
    document.addEventListener("keydown", listen);
    try {
      renderStudioChat(chat);
      const menu = await openRowMenu("Plan my week");
      fireEvent.keyDown(within(menu).getAllByRole("menuitem")[0]!, { key: "Backspace" });
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveAccessibleName("Delete Plan my week?");
      expect(chat.deleteConversation).not.toHaveBeenCalled();
      expect(pageKeys).not.toContain("Backspace");
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      document.removeEventListener("keydown", listen);
    }
  });

  it("Delete opens the confirmation off macOS; Enter on the focused Rename runs Rename", async () => {
    const chat = chatState();
    renderStudioChat(chat);
    fireEvent.keyDown(await openRowMenu("Plan my week"), { key: "Delete" });
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(chat.deleteConversation).not.toHaveBeenCalled();
    const rename = item(await openRowMenu("Plan my week"), "Rename");
    rename.focus();
    fireEvent.keyDown(rename, { key: "Enter" });
    expect(takeChatActionRequest("chat_week", "rename")).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Backspace does nothing while the menu is closed, or for a running chat", async () => {
    const chat = chatState();
    renderStudioChat(chat);
    fireEvent.keyDown(sessionRow("Plan my week"), { key: "Backspace" });
    fireEvent.keyDown(await openRowMenu("Long build"), { key: "Backspace" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(chat.deleteConversation).not.toHaveBeenCalled();
  });

  it("a pinned ordinary chat offers Unpin, which unpins it on the server", async () => {
    const chat = chatState();
    renderStudioChat(chat);
    const menu = await openRowMenu("Pinned notes");
    expect(labels(menu)).toContain("Unpin");
    expect(labels(menu)).not.toContain("Pin");
    fireEvent.click(item(menu, "Unpin"));
    expect(chat.chatRowActions.pin).toHaveBeenCalledWith("chat_pinned", false);
  });

  it("Move to project lists the owner's projects with the current one disabled, and moves the chat", async () => {
    const chat = chatState();
    renderStudioChat(chat);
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
    renderStudioChat(chat);
    const menu = await openRowMenu("Long build");
    for (const name of ["Move to project", "Archive", "Delete"]) expect(item(menu, name)).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(item(menu, "Archive"));
    expect(chat.archiveConversation).not.toHaveBeenCalled();
  });

  it("Delete asks first and deletes only on confirm", async () => {
    const chat = chatState();
    renderStudioChat(chat);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Delete"));
    const dialog = await screen.findByRole("alertdialog");
    expect(chat.deleteConversation).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(chat.deleteConversation).toHaveBeenCalledWith("chat_week"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("a pending A confirmation cannot delete the same chat id through client B", async () => {
    const chatA = Object.assign(chatState(), { authorityKey: "scope-a", gatewayUrl: "https://scope-a.invalid" });
    const chatB = Object.assign(chatState(), { authorityKey: "scope-b", gatewayUrl: "https://scope-b.invalid" });
    const mounted = renderStudioChat(chatA);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Delete"));
    mounted.rerender(<WebViewHost chat={chatB} />);
    const stale = screen.queryByRole("alertdialog");
    if (stale) fireEvent.click(within(stale).getByRole("button", { name: "Delete chat" }));
    await act(async () => undefined);
    expect(chatB.deleteConversation).not.toHaveBeenCalled();
    expect(chatA.deleteConversation).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("late A success preserves B's replacement confirmation and active Chat window", async () => {
    let finishA!: (value: boolean) => void;
    const responseA = new Promise<boolean>((resolve) => { finishA = resolve; });
    const chatA = Object.assign(chatState(), { authorityKey: "scope-a", gatewayUrl: "https://scope-a.invalid" });
    chatA.deleteConversation.mockImplementationOnce(() => responseA);
    const mounted = renderStudioChat(chatA);
    fireEvent.click(sessionRow("Plan my week"));
    fireEvent.click(item(await openRowMenu("Plan my week"), "Delete"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete chat" }));
    expect(chatA.deleteConversation).toHaveBeenCalledTimes(1);
    const chatB = Object.assign(chatState(), { authorityKey: "scope-b", gatewayUrl: "https://scope-b.invalid", sessionId: "chat_week" });
    mounted.rerender(<WebViewHost chat={chatB} />);
    const bWindowId = useWindowManager.getState().focusedWindowId;
    // Deliver B's action through the production registry. This isolates response
    // ownership even if the earlier dialog incorrectly still blocks pointer input.
    const deleteAction = sidebarRowMenus.get("chat.delete");
    if (!deleteAction?.run) throw new Error("Chat delete action was not registered");
    act(() => deleteAction.run?.({ rowKind: "chat", id: "chat_week", ref: { kind: "chat", computerId: "computer:primary", chatId: "chat_week" } }));
    const bDialog = await screen.findByRole("alertdialog");
    await act(async () => { finishA(true); await responseA; });
    expect(bDialog).toBeInTheDocument();
    expect(within(bDialog).getByRole("button", { name: "Delete chat" })).toBeEnabled();
    expect(useWindowManager.getState().windows.some((window) => window.id === bWindowId)).toBe(true);
    expect(useWindowManager.getState().focusedWindowId).toBe(bWindowId);
    expect(chatB.deleteConversation).not.toHaveBeenCalled();
  });

  it("Archive archives the chat", async () => {
    const chat = chatState();
    renderStudioChat(chat);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Archive"));
    await waitFor(() => expect(chat.archiveConversation).toHaveBeenCalledWith("chat_week"));
  });

  it("Fork forks the whole chat and opens the fork", async () => {
    const chat = chatState();
    renderStudioChat(chat);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Fork"));
    await waitFor(() => expect(chat.switchConversation).toHaveBeenCalledWith("chat_forked"));
    expect(fork).toHaveBeenCalledWith("chat_week", expect.objectContaining({ clientRequestId: expect.any(String) }));
  });

  it("Rename and Share open the chat and hand the action to its header", async () => {
    const chat = chatState();
    renderStudioChat(chat);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Rename"));
    expect(chat.switchConversation).toHaveBeenCalledWith("chat_week");
    expect(useWindowManager.getState().windows.some((win) => win.path === "__chat__")).toBe(true);
    expect(takeChatActionRequest("chat_week", "rename")).toBe(true);
    fireEvent.click(item(await openRowMenu("Plan my week"), "Share…"));
    expect(takeChatActionRequest("chat_week", "share")).toBe(true);
  });
});
