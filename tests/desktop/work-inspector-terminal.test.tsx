// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CanonicalChatDetailResponse, CanonicalSideChatSnapshot, CanonicalSideChatTurnRequest, RuntimeSummary, TerminalSessionSummary } from "@matrix-os/contracts";
import { SideChatPanel } from "@matrix-os/ui";
import { useUi } from "@desktop/renderer/src/stores/ui";
import { useInspectorFileViews } from "@desktop/renderer/src/stores/files-navigation";
import { CanonicalChatClientProvider } from "@desktop/renderer/src/features/chat/CanonicalChatClientContext";
import { SideChatDraftContext, WorkArchiveProvider, WorkArchiveOutlet, useWorkArchiveNavigation } from "@desktop/renderer/src/features/work/WorkSurfaceRuntime";
import type { CanonicalChatClient } from "@desktop/renderer/src/lib/canonical-chat-client";
import { WorkFilesInspector } from "@desktop/renderer/src/features/work/WorkFilesInspector";
import { ResponsiveWorkInspector } from "@desktop/renderer/src/features/work/WorkTab";
import { ChatFileNavigationProvider, useChatFileNavigation } from "@desktop/renderer/src/features/work/ChatFileNavigation";
import type { Project } from "@desktop/renderer/src/stores/board";
import { useCodingAgentWorkspace } from "@desktop/renderer/src/stores/coding-agent-workspace";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { chatInspectorLayoutKey, useChatInspectorLayout } from "@desktop/renderer/src/stores/files-navigation";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const resizeObserverCallbacks: ResizeObserverCallback[] = [];

class NoopResizeObserver implements ResizeObserver {
  constructor(private callback: ResizeObserverCallback) {}
  observe(target: Element) { if (target.hasAttribute("data-layout")) resizeObserverCallbacks.push(this.callback); }
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}

const terminalViewMock = vi.hoisted(() => ({
  props: [] as Array<{ sessionName: string; chatId?: string; active?: boolean }>,
}));

vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: (props: { sessionName: string; chatId?: string; active?: boolean }) => {
    terminalViewMock.props.push(props);
    return <div data-testid="work-terminal" data-session={props.sessionName} data-chat={props.chatId} data-active={String(props.active)} />;
  },
}));

const NOW = "2026-08-28T10:00:00.000Z";
const { snapshot } = createCanonicalChatFixture("completed");
const WORKSPACE_ID = `tws_${"a".repeat(32)}`;

function refKey(label: string): string {
  const value = [...label].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 0);
  return `${WORKSPACE_ID}:tt_${value.toString(16).padStart(32, "0")}`;
}

function terminal(id: string): TerminalSessionSummary {
  return { id, name: id, status: "running", attachable: true, createdAt: NOW, updatedAt: NOW };
}

function summary(items: TerminalSessionSummary[]): RuntimeSummary {
  return {
    runtime: { id: "rt_primary", label: "Primary", status: "available" },
    capabilities: [], providers: [],
    projects: { items: [], hasMore: false, limit: 20 },
    activeThreads: { items: [], hasMore: false, limit: 20 },
    attentionThreads: { items: [], hasMore: false, limit: 20 },
    terminalWorkspaces: {
      items: [{
        id: WORKSPACE_ID,
        scope: "main",
        name: "Main",
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
        tabs: items.map((item, order) => ({
          id: refKey(item.id).split(":")[1]!,
          workspaceId: WORKSPACE_ID,
          name: item.name,
          cwd: "",
          status: item.status === "stale" ? "unavailable" : item.status,
          revision: 1,
          order,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        })),
      }],
      hasMore: false,
      limit: 50,
    },
    previewSessions: { items: [], hasMore: false, limit: 50 },
    recentActivity: { items: [], hasMore: false, limit: 20 },
    limits: { maxPromptBytes: 16_384, maxAttachmentCount: 8, maxTerminalInputBytes: 8_192, maxListItems: 20 },
    serverTime: NOW,
  };
}

function detail(chatId: string, sessionId?: string): CanonicalChatDetailResponse {
  const run = { ...snapshot.runs[0]!, id: `run_${chatId}`, chatId };
  return {
    record: { ...snapshot, chat: { ...snapshot.chat, id: chatId } },
    messages: [], turns: [], runs: [run],
    activities: sessionId ? [{
      id: `activity_${chatId}`,
      chatId,
      runId: run.id,
      occurredAt: NOW,
      type: "terminal.bound",
      terminalSessionId: refKey(sessionId),
    }] : [],
  };
}

function projectDetail(chatId: string, sessionId?: string): {
  chatDetail: CanonicalChatDetailResponse;
  project: Project;
} {
  const project: Project = { id: "project_stable", slug: "matrix-os", name: "Matrix OS", kind: "github" };
  const chatDetail = detail(chatId, sessionId);
  chatDetail.record = { ...chatDetail.record, projectId: project.id };
  chatDetail.runs = chatDetail.runs.map((run) => ({
    ...run,
    executionRoot: { kind: "project" as const, projectId: project.id },
  }));
  return { chatDetail, project };
}

describe("Work Files and Terminal inspector", () => {
  it.each(["replace-client", "unmount"])("cancels a Side question when %s happens while its thread is created", async change => {
    let finish!: (value: CanonicalSideChatSnapshot) => void;
    const oldClient = {
      getSideChat: vi.fn(async () => ({ threadId: null, messages: [] })),
      createSideChat: vi.fn(() => new Promise<CanonicalSideChatSnapshot>(resolve => { finish = resolve; })),
      askSideChat: vi.fn(async () => ({ threadId: "side_original", messages: [] })),
    };
    const replacement = { ...oldClient, getSideChat: vi.fn(async () => ({ threadId: "side_replacement", messages: [] })), askSideChat: vi.fn(async () => ({ threadId: "side_replacement", messages: [] })) };
    const view = render(<SideChatPanel chatId="chat_original" client={oldClient} onSendToMain={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText("Loading side chat…")).toBeNull());
    fireEvent.change(screen.getByRole("textbox", { name: "Ask side chat" }), { target: { value: "Original private question" } });
    fireEvent.click(screen.getByRole("button", { name: "Send side question" }));
    await waitFor(() => expect(oldClient.createSideChat).toHaveBeenCalledOnce());
    if (change === "unmount") view.unmount();
    else view.rerender(<SideChatPanel chatId="chat_original" client={replacement} onSendToMain={vi.fn()} />);
    await act(async () => finish({ threadId: "side_original", messages: [] }));
    expect(oldClient.askSideChat).not.toHaveBeenCalled();
    expect(replacement.askSideChat).not.toHaveBeenCalled();
    if (change === "replace-client") {
      fireEvent.change(screen.getByRole("textbox", { name: "Ask side chat" }), { target: { value: "New session question" } });
      fireEvent.click(screen.getByRole("button", { name: "Send side question" }));
      await waitFor(() => expect(replacement.askSideChat).toHaveBeenCalledWith("chat_original", expect.objectContaining({ text: "New session question" })));
    }
  });

  it("retains the real unsent Side chat question while visiting Archives", async () => {
    const getSideChat = vi.fn(async () => ({ threadId: "side_fixture", messages: [] }));
    const client = { getSideChat, list: vi.fn(async () => ({ items: [] })), askSideChat: vi.fn() } as unknown as CanonicalChatClient;
    function ArchiveJourney() {
      const archive = useWorkArchiveNavigation()!;
      return <><button onClick={archive.show}>Visit archives</button><button onClick={archive.close}>Return to chat</button>
        <WorkArchiveOutlet client={client} projects={[]}><SideChatPanel chatId="chat_archive_draft" client={client} onSendToMain={vi.fn()} /></WorkArchiveOutlet></>;
    }
    render(<WorkArchiveProvider><ArchiveJourney /></WorkArchiveProvider>);
    await waitFor(() => expect(getSideChat).toHaveBeenCalledOnce());
    const input = screen.getByRole("textbox", { name: "Ask side chat" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Keep this question while I visit Archives" } });
    fireEvent.click(screen.getByRole("button", { name: "Visit archives" }));
    expect(screen.getByRole("heading", { name: "Archived chats" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Ask side chat" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Return to chat" }));
    expect(screen.getByRole("textbox", { name: "Ask side chat" })).toBe(input);
    expect(input.value).toBe("Keep this question while I visit Archives");
    expect(getSideChat).toHaveBeenCalledOnce();
    expect(client.askSideChat).not.toHaveBeenCalled();
  });

  it("keeps the real Side chat question and inspector instance when hidden and reopened", async () => {
    useConnection.setState({ userId: "user_test" });
    const chatDetail = detail("chat_hide_draft");
    const key = chatInspectorLayoutKey("user_test", "primary", "chat_hide_draft");
    useChatInspectorLayout.getState().update(key, { selectedTabId: "side-chat", openTabIds: ["files", "side-chat"] });
    const getSideChat = vi.fn(async () => ({ threadId: "side_fixture", messages: [] }));
    const client = { getSideChat, createSideChat: vi.fn(), askSideChat: vi.fn() } as unknown as CanonicalChatClient;
    const { api, runtimeSlot, authGeneration } = useConnection.getState();
    const draftContext = { pending: null, request: vi.fn(), consume: vi.fn() };
    const renderInspector = (visible: boolean) => <CanonicalChatClientProvider api={api} client={client} runtimeSlot={runtimeSlot} authGeneration={authGeneration}>
      <SideChatDraftContext.Provider value={draftContext}>
        <ResponsiveWorkInspector detail={chatDetail} projects={[]} visible={visible} active layout="wide" width={400} maxWidth={820}
          onClose={vi.fn()} onOpen={vi.fn()} onResizeStart={vi.fn()} onResizeKeyboard={vi.fn()} onResetWidth={vi.fn()}
          closeButtonRef={null} openButtonRef={null} regionRef={null} showInlineControls />
      </SideChatDraftContext.Provider>
    </CanonicalChatClientProvider>;
    const view = render(renderInspector(true));
    await waitFor(() => expect(getSideChat).toHaveBeenCalledOnce());
    const input = screen.getByRole("textbox", { name: "Ask side chat" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Keep this unsent side question" } });
    view.rerender(renderInspector(false));
    expect(screen.queryByRole("textbox", { name: "Ask side chat" })).toBeNull();
    view.rerender(renderInspector(true));
    expect(screen.getByRole("textbox", { name: "Ask side chat" })).toBe(input);
    expect(input.value).toBe("Keep this unsent side question");
    expect(getSideChat).toHaveBeenCalledOnce();
    expect(client.askSideChat).not.toHaveBeenCalled();
  });

  it.each([null, "Revised question"])("uses the saved Side chat request identity on retry unless the draft changes to %s", async revisedDraft => {
    const client = {
      getSideChat: vi.fn(async () => ({ threadId: "side_fixture", messages: [] })),
      createSideChat: vi.fn(),
      askSideChat: vi.fn<(chatId: string, input: CanonicalSideChatTurnRequest) => Promise<CanonicalSideChatSnapshot>>().mockRejectedValueOnce(new Error("Synthetic lost response")).mockResolvedValue({ threadId: "side_fixture", messages: [] }),
    };
    render(<SideChatPanel chatId="chat_retry_identity" client={client} onSendToMain={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Ask side chat" }) as HTMLTextAreaElement;
    const send = screen.getByRole("button", { name: "Send side question" }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "Original question" } });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await screen.findByRole("alert");
    expect(input.value).toBe("Original question");
    const originalId = client.askSideChat.mock.calls[0]![1].clientRequestId;
    if (revisedDraft) fireEvent.change(input, { target: { value: revisedDraft } });
    fireEvent.click(send);
    await waitFor(() => expect(client.askSideChat).toHaveBeenCalledTimes(2));
    const retryId = client.askSideChat.mock.calls[1]![1].clientRequestId;
    if (revisedDraft) expect(retryId).not.toBe(originalId);
    else expect(retryId).toBe(originalId);
    await waitFor(() => expect(input.value).toBe(""));
    fireEvent.change(input, { target: { value: revisedDraft ?? "Original question" } });
    fireEvent.click(send);
    await waitFor(() => expect(client.askSideChat).toHaveBeenCalledTimes(3));
    expect(client.askSideChat.mock.calls[2]![1].clientRequestId).not.toBe(retryId);
  });

  it.each(["Next question", "First question"])("preserves the edited Side chat draft %s when an earlier answer completes", async nextDraft => {
    let answer!: (value: CanonicalSideChatSnapshot) => void;
    const client = {
      getSideChat: vi.fn(async () => ({ threadId: "side_fixture", messages: [] })),
      createSideChat: vi.fn(),
      askSideChat: vi.fn(() => new Promise<CanonicalSideChatSnapshot>(resolve => { answer = resolve; })),
    };
    render(<SideChatPanel chatId="chat_draft" client={client} onSendToMain={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Ask side chat" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "First question" } });
    const send = screen.getByRole("button", { name: "Send side question" }) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(client.askSideChat).toHaveBeenCalledOnce());
    fireEvent.change(input, { target: { value: "Editing the next draft" } });
    fireEvent.change(input, { target: { value: nextDraft } });
    await act(async () => answer({ threadId: "side_fixture", messages: [{ seq: 1, role: "assistant", content: "First answer", createdAt: NOW }] }));
    expect(await screen.findByText("First answer")).toBeTruthy();
    expect(input.value).toBe(nextDraft);
  });

  it("retries a failed Side chat read without losing the question already typed", async () => {
    const client = {
      getSideChat: vi.fn().mockRejectedValueOnce(new Error("Synthetic offline read")).mockResolvedValueOnce({
        threadId: "side_fixture", messages: [{ seq: 1, role: "assistant", content: "Saved answer", createdAt: NOW }],
      }),
      createSideChat: vi.fn(), askSideChat: vi.fn(),
    };
    render(<SideChatPanel chatId="chat_retry" client={client} onSendToMain={vi.fn()} />);
    await screen.findByRole("alert");
    const input = screen.getByRole("textbox", { name: "Ask side chat" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Keep this question" } });
    const retry = screen.getByRole("button", { name: "Retry loading side chat" });
    expect((screen.getByRole("button", { name: "Send side question" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(retry);
    expect(await screen.findByText("Saved answer")).toBeTruthy();
    expect(client.getSideChat).toHaveBeenCalledTimes(2);
    expect(input.value).toBe("Keep this question");
    expect((screen.getByRole("button", { name: "Send side question" }) as HTMLButtonElement).disabled).toBe(false);
    expect(client.askSideChat).not.toHaveBeenCalled();
  });

  it("does not offer Side chat in the New tab picker before its main chat exists", async () => {
    render(<WorkFilesInspector projects={[]} active />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Add inspector tab" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New tab" }));
    expect(screen.getByRole("tabpanel", { name: "New tab" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Side chat/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Browser/ })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Side chat" })).toBeNull();
  });

  it("turns a New tab picker into a side chat and hides the extra add button while choosing", async () => {
    render(<WorkFilesInspector detail={detail("chat_picker")} projects={[]} active/>);
    fireEvent.click(screen.getByRole("button", { name: "Add inspector tab" }));
    expect(screen.getByRole("tabpanel", { name: "New tab" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add inspector tab" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Side chat/ }));
    expect(screen.getByRole("tab", { name: "Side chat" }).getAttribute("aria-selected")).toBe("true");
  });

  // UX polish (Hamed 2026-12-13): × on the panel's last tab hides the panel instead of leaving a
  // lone New tab behind; other closes keep it open.
  it("hides the inspector when its last tab is closed, and keeps it open while other tabs remain", () => {
    const onClose = vi.fn();
    render(<WorkFilesInspector detail={detail("chat_close_last")} projects={[]} active onClose={onClose}/>);
    fireEvent.click(screen.getByRole("button", { name: "Add inspector tab" }));
    fireEvent.click(screen.getByRole("button", { name: /Side chat/ }));
    fireEvent.click(screen.getByRole("button", { name: "Close Side chat tab" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close Files tab" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
  // Hamed 2026-12-13: ⌘W with focus in the chat's side panel closed the whole chat. It closes the panel's tab.
  it("closes the side panel's tab on ⌘W while it holds focus, and leaves it alone otherwise", async () => {
    const { closeFocusedInspectorTab } = await import("@desktop/renderer/src/features/work/inspector-close");
    const onClose = vi.fn();
    render(<WorkFilesInspector detail={detail("chat_focus_close")} projects={[]} active onClose={onClose}/>);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    expect(closeFocusedInspectorTab()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    act(() => screen.getByRole("tab", { name: "Files" }).focus());
    let handled = false;
    act(() => { handled = closeFocusedInspectorTab(); });
    expect(handled).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    outside.remove();
  });
  it("keeps a saved terminal tab while a cached summary is being refreshed", async () => {
    useConnection.setState({ userId: "user_test" });
    useCodingAgentWorkspace.setState({ summary: summary([]), summaryRevision: 1 });
    const sessionId = refKey("terminal_live");
    const id = `terminal:${sessionId}`;
    const key = chatInspectorLayoutKey("user_test", "primary", "chat_cached");
    useChatInspectorLayout.getState().update(key, { selectedTabId: id, openTabIds: ["files", id] });
    let finishRefresh: (() => void) | undefined;
    const refresh = vi.fn(() => new Promise<void>((resolve) => { finishRefresh = resolve; }));
    useCodingAgentWorkspace.setState({ refresh });

    render(<WorkFilesInspector detail={detail("chat_cached", "terminal_live")} projects={[]} active />);

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.getByRole("tab", { name: sessionId })).toBeTruthy();
    expect(useChatInspectorLayout.getState().get(key)?.openTabIds).toContain(id);

    act(() => {
      useCodingAgentWorkspace.setState({ summary: summary([terminal("terminal_live")]), summaryRevision: 2 });
      finishRefresh?.();
    });
    expect(screen.getByRole("tab", { name: sessionId })).toBeTruthy();
    expect(useChatInspectorLayout.getState().get(key)?.openTabIds).toContain(id);
  });
  it("removes saved terminal tabs that are absent after session discovery", async () => {
    useConnection.setState({ userId: "user_test" });
    useCodingAgentWorkspace.setState({ summary: summary([]), summaryRevision: 1, refresh: vi.fn(async () => {
      useCodingAgentWorkspace.setState({ summaryRevision: 2 });
    }) });
    const key = chatInspectorLayoutKey("user_test", "primary", "chat_stale");
    useChatInspectorLayout.getState().update(key, { selectedTabId: "terminal:missing", openTabIds: ["files", "terminal:missing"] });
    render(<WorkFilesInspector detail={detail("chat_stale")} projects={[]} active />);
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull());
    expect(useChatInspectorLayout.getState().get(key)?.openTabIds).toEqual(["files"]);
  });
  it("removes a saved chat-bound terminal when discovery finds no live session", async () => {
    useConnection.setState({ userId: "user_test" });
    useCodingAgentWorkspace.setState({ status: "ready", summary: summary([]), summaryRevision: 1, refresh: vi.fn(async () => {
      useCodingAgentWorkspace.setState({ summaryRevision: 2 });
    }) });
    const id = `terminal:${refKey("terminal_missing")}`;
    const key = chatInspectorLayoutKey("user_test", "primary", "chat_bound_stale");
    useChatInspectorLayout.getState().update(key, { selectedTabId: id, openTabIds: ["files", id] });

    render(<WorkFilesInspector detail={detail("chat_bound_stale", "terminal_missing")} projects={[]} active />);

    await waitFor(() => expect(screen.queryByRole("tab", { name: refKey("terminal_missing") })).toBeNull());
    expect(useChatInspectorLayout.getState().get(key)?.openTabIds).toEqual(["files"]);
    expect(useConnection.getState().api?.delete).not.toHaveBeenCalled();
  });
  it("opens a message file in the matching Chat inspector and reveals the panel", async () => {
    const reveal = vi.fn();
    const { chatDetail, project } = projectDetail("chat_message");
    function MessageFile() {
      const navigation = useChatFileNavigation();
      return <button onClick={() => navigation?.open({ chatId: "chat_message", target: {
        kind: "project", projectId: "matrix-os", path: "README.md", label: "README.md",
      } })}>Message file</button>;
    }
    render(<ChatFileNavigationProvider reveal={reveal}>
      <MessageFile />
      <WorkFilesInspector detail={chatDetail} projects={[project]} active />
    </ChatFileNavigationProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Message file" }));
    expect(reveal).toHaveBeenCalledOnce();
    expect(await screen.findByRole("tabpanel", { name: "File preview" })).toBeTruthy();
  });

  beforeAll(() => { globalThis.ResizeObserver = NoopResizeObserver; });
  beforeEach(() => {
    useInspectorFileViews.setState({ views: [] });
    resizeObserverCallbacks.length = 0;
    terminalViewMock.props = [];
    useConnection.setState({
      ...useConnection.getInitialState(),
      status: "signed-in",
      runtimeSlot: "primary",
      authGeneration: 1,
      api: {
        baseUrl: "https://matrix.test",
        forRuntime(runtimeSlot: string) {
          expect(runtimeSlot).toBe("primary");
          return this;
        },
        get: vi.fn(async (url: string) => {
          const query = new URL(url, "https://matrix.test").searchParams;
          const path = query.get("path") ?? "README.md";
          return {
            resource: {
              kind: "project",
              projectId: query.get("projectId") ?? "matrix-os",
              ...(query.get("worktreeId") ? { worktreeId: query.get("worktreeId") } : {}),
              path,
            },
            name: path.split("/").at(-1),
            mimeType: "text/plain",
            sizeBytes: path === "src/alpha.txt" ? 5 : path === "src/beta.txt" ? 4 : 6,
            kind: "text",
            version: "etag_readme",
            canDownload: true,
          };
        }),
        getBlob: vi.fn(async (url: string) => {
          const path = new URL(url, "https://matrix.test").searchParams.get("path");
          return new Blob([path === "src/alpha.txt" ? "alpha" : path === "src/beta.txt" ? "beta" : "README"], { type: "text/plain" });
        }),
        post: vi.fn(async (path: string, body: { name?: string }) => path.endsWith("/ensure")
          ? { workspace: { id: WORKSPACE_ID } }
          : {
              tab: {
                id: refKey(body.name ?? "Chat terminal").split(":")[1],
                name: body.name ?? "Chat terminal",
                status: "running",
                createdAt: NOW,
                updatedAt: NOW,
              },
            }),
        delete: vi.fn(async () => ({})),
      } as never,
    }, true);
    useCodingAgentWorkspace.setState({
      ...useCodingAgentWorkspace.getInitialState(),
      status: "ready",
      summary: summary([terminal("terminal_first"), terminal("terminal_second"), terminal("terminal_unrelated")]),
      refresh: vi.fn(async () => undefined),
    }, true);
    Object.defineProperty(window, "operator", {
      configurable: true,
      value: { invoke: vi.fn(async (channel: string, request?: unknown) => {
        if (channel === "runtime:browse-files") {
          return {
            directory: { kind: "directory" },
            entries: { items: [{ path: "README.md", kind: "file", sizeBytes: 6 }] },
          };
        }
        if (channel === "runtime:get-file-content") {
          const path = (request as { path: string }).path;
          return {
            metadata: { path, kind: "file", sizeBytes: 6, etag: "etag_readme", updatedAt: NOW },
            content: "README",
            encoding: "utf8",
            truncated: false,
            limitBytes: 65_536,
          };
        }
        return { ok: true };
      }), on: vi.fn(() => () => undefined) },
    });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("keeps the inspector menu above native browser views and releases its overlay on unmount", async () => {
    useUi.setState({ rendererOverlayCount: 0 });
    const view = render(<WorkFilesInspector scope={{ kind: "home", chatId: "overlay-menu" }} projects={[]} active />);
    const trigger = screen.getByRole("button", { name: "Add inspector tab" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await screen.findByRole("menuitem", { name: "Browser" });
    expect(useUi.getState().rendererOverlayCount).toBe(1);
    view.unmount();
    expect(useUi.getState().rendererOverlayCount).toBe(0);
  });

  it("restores the selected file, folder expansion, filter, scroll and tree height after closing the inspector", async () => {
    const scope = { kind: "home" as const, chatId: "remember-files" };
    const api = useConnection.getState().api!;
    vi.mocked(api.get).mockImplementation(async (url: string) => url.startsWith("/api/files/list")
      ? { entries: url.endsWith("path=notes") ? [{ name: "guide.md", type: "file" }] : [{ name: "notes", type: "directory" }] } : {
        resource: { kind: "home", path: "notes/guide.md" }, name: "guide.md", kind: "text", mimeType: "text/plain", sizeBytes: 6, version: "v1", canDownload: true,
      });
    let view = render(<WorkFilesInspector scope={scope} projects={[]} active />);
    fireEvent.click(await screen.findByRole("button", { name: "Expand folder notes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open file notes/guide.md" }));
    const scroller = view.container.querySelector("[data-file-tree-scroll]") as HTMLElement;
    scroller.scrollTop = 165;
    fireEvent.scroll(scroller);
    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize file list" }), { key: "ArrowDown" });
    view.unmount();
    const persisted = localStorage.getItem("matrix-inspector-file-views-v1")!;
    useInspectorFileViews.setState({ views: [] });
    localStorage.setItem("matrix-inspector-file-views-v1", persisted);
    await useInspectorFileViews.persist.rehydrate();
    view = render(<WorkFilesInspector scope={scope} projects={[]} active />);
    expect(await screen.findByRole("button", { name: "Collapse folder notes" })).toBeTruthy();
    expect(await screen.findByRole("tabpanel", { name: "File preview" })).toBeTruthy();
    expect((view.container.querySelector("[data-file-tree-scroll]") as HTMLElement).scrollTop).toBe(165);
    expect(screen.getByRole("separator", { name: "Resize file list" }).getAttribute("aria-valuenow")).toBe("316");
    fireEvent.click(screen.getByRole("button", { name: "Filter files" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "guide" } });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide file tree" }));
    view.unmount();
    const restored = render(<WorkFilesInspector scope={scope} projects={[]} active />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Show file tree" }));
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("guide");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(await screen.findByRole("button", { name: "Collapse folder notes" }));
    restored.unmount();
    render(<WorkFilesInspector scope={scope} projects={[]} active />);
    expect(await screen.findByRole("button", { name: "Expand folder notes" })).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: "File preview" })).toBeTruthy();
  });

  it("hides and restores the file tree while preserving its search", () => {
    render(<WorkFilesInspector scope={{ kind: "home", chatId: "chat" }} projects={[]} active />);
    expect(screen.queryByRole("searchbox", { name: "Filter files" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Filter files" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter files" }), { target: { value: "notes" } });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide file tree" }));
    expect(screen.queryByRole("searchbox", { name: "Filter files" })).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Show file tree" }));
    expect((screen.getByRole("searchbox", { name: "Filter files" }) as HTMLInputElement).value).toBe("notes");
  });

  it("uses addable tabs without a Conversation tools header", () => {
    render(<WorkFilesInspector detail={detail("chat_first", "terminal_first")} projects={[]} active />);

    const inspector = screen.getByRole("complementary", { name: "Chat inspector" });
    expect(inspector.classList.contains("border-l")).toBe(true);
    expect(screen.queryByText("Conversation tools")).toBeNull();
    expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));

    expect(screen.getByRole("tab", { name: "terminal_first" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("work-terminal").getAttribute("data-active")).toBe("true");
  });

  it("creates and immediately opens a new Chat-bound terminal", async () => {
    render(<WorkFilesInspector detail={detail("chat_fresh")} projects={[]} active />);

    fireEvent.click(screen.getByRole("button", { name: "Add inspector tab" }));
    fireEvent.click(screen.getByRole("button", { name: /Terminal/ }));

    await waitFor(() => expect(useConnection.getState().api?.post).toHaveBeenCalledWith(
      `/api/terminal/workspaces/${WORKSPACE_ID}/tabs`,
      expect.objectContaining({ chatId: "chat_fresh", name: "Chat terminal" }),
    ));
    expect((await screen.findByTestId("work-terminal")).getAttribute("data-chat")).toBe("chat_fresh");
  });

  it("creates a Chat identity before opening a terminal from New Chat", async () => {
    const resolveDraftChatId = vi.fn(async () => "chat_from_draft");
    const onDraftTerminalCreated = vi.fn();
    render(
      <WorkFilesInspector
        scope={{ kind: "home", chatId: "draft:global" }}
        projects={[]}
        active
        resolveDraftChatId={resolveDraftChatId}
        onDraftTerminalCreated={onDraftTerminalCreated}
      />,
    );

    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "New terminal" }));

    await waitFor(() => expect(resolveDraftChatId).toHaveBeenCalledOnce());
    await waitFor(() => expect(useConnection.getState().api?.post).toHaveBeenCalledWith(
      `/api/terminal/workspaces/${WORKSPACE_ID}/tabs`,
      expect.objectContaining({ chatId: "chat_from_draft", name: "Chat terminal" }),
    ));
    expect((await screen.findByTestId("work-terminal")).getAttribute("data-chat")).toBe("chat_from_draft");
    expect(onDraftTerminalCreated).toHaveBeenCalledWith(
      "chat_from_draft",
      expect.objectContaining({ id: expect.stringMatching(/^tws_.+:tt_.+$/) }),
    );
  });

  // WS-5 request (requests/ws5-ws9-inspector-show-tab.md): the Studio Chat header's Files and
  // Terminal icons (Figma 3b.2) open the inspector on that tab. Each request acts once.
  describe("showTabRequest", () => {
    it("selects Files once per request and moves focus only for a request", async () => {
      const chatDetail = detail("chat_show_files", "terminal_first");
      const view = render(<WorkFilesInspector detail={chatDetail} projects={[]} active />);
      fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
      fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));
      expect(screen.getByRole("tab", { name: "terminal_first" }).getAttribute("aria-selected")).toBe("true");
      const before = document.activeElement;

      // A plain re-render never steals focus.
      view.rerender(<WorkFilesInspector detail={chatDetail} projects={[]} active />);
      expect(document.activeElement).toBe(before);

      const request = { id: 1, tab: "files" as const };
      view.rerender(<WorkFilesInspector detail={chatDetail} projects={[]} active showTabRequest={request} />);
      const files = screen.getByRole("tab", { name: "Files" });
      expect(files.getAttribute("aria-selected")).toBe("true");
      await waitFor(() => expect(document.activeElement).toBe(files));

      // The same request again (a re-render) does not re-select after the user moved on.
      fireEvent.click(screen.getByRole("tab", { name: "terminal_first" }));
      view.rerender(<WorkFilesInspector detail={chatDetail} projects={[]} active showTabRequest={request} />);
      expect(screen.getByRole("tab", { name: "terminal_first" }).getAttribute("aria-selected")).toBe("true");

      view.rerender(<WorkFilesInspector detail={chatDetail} projects={[]} active showTabRequest={{ id: 2, tab: "files" }} />);
      expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
    });

    it("creates a new Chat terminal through the inspector's own path and focuses its tab", async () => {
      render(<WorkFilesInspector detail={detail("chat_show_terminal")} projects={[]} active showTabRequest={{ id: 1, tab: "new-terminal" }} />);
      await waitFor(() => expect(useConnection.getState().api?.post).toHaveBeenCalledWith(
        `/api/terminal/workspaces/${WORKSPACE_ID}/tabs`,
        expect.objectContaining({ chatId: "chat_show_terminal", name: "Chat terminal" }),
      ));
      expect((await screen.findByTestId("work-terminal")).getAttribute("data-chat")).toBe("chat_show_terminal");
      const selected = screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")!;
      expect(selected.textContent).not.toContain("Files");
      await waitFor(() => expect(document.activeElement).toBe(selected));
    });

    it("runs a new-terminal request once even if the inspector remounts with it", async () => {
      const request = { id: 7, tab: "new-terminal" as const };
      const post = useConnection.getState().api!.post as ReturnType<typeof vi.fn>;
      const first = render(<WorkFilesInspector detail={detail("chat_once")} projects={[]} active showTabRequest={request} />);
      await screen.findByTestId("work-terminal");
      first.unmount();
      render(<WorkFilesInspector detail={detail("chat_once")} projects={[]} active showTabRequest={request} />);
      await Promise.resolve();
      expect(post.mock.calls.filter(([path]) => String(path).endsWith("/tabs"))).toHaveLength(1);
    });

    it("creates a draft Chat before the terminal, like the inspector's own control", async () => {
      const resolveDraftChatId = vi.fn(async () => "chat_from_header");
      const onDraftTerminalCreated = vi.fn();
      render(<WorkFilesInspector scope={{ kind: "home", chatId: "draft:global" }} projects={[]} active
        resolveDraftChatId={resolveDraftChatId} onDraftTerminalCreated={onDraftTerminalCreated}
        showTabRequest={{ id: 1, tab: "new-terminal" }} />);
      await waitFor(() => expect(onDraftTerminalCreated).toHaveBeenCalledWith("chat_from_header", expect.objectContaining({ id: expect.stringMatching(/^tws_/) })));
    });
  });

  it("keeps multiple chat-bound terminal tabs while activating only the selected one", () => {
    const chatDetail = detail("chat_multi", "terminal_first");
    chatDetail.activities.push({
      id: "activity_terminal_second",
      chatId: "chat_multi",
      runId: chatDetail.runs[0]!.id,
      occurredAt: NOW,
      type: "terminal.bound",
      terminalSessionId: refKey("terminal_second"),
    });
    render(<WorkFilesInspector detail={chatDetail} projects={[]} active />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_second" }));

    expect(screen.getByRole("tab", { name: "terminal_first" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "terminal_second" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByTestId("work-terminal").map((node) => node.getAttribute("data-active"))).toEqual(["false", "true"]);

    fireEvent.click(screen.getByRole("tab", { name: "terminal_first" }));
    expect(screen.getAllByTestId("work-terminal").map((node) => node.getAttribute("data-active"))).toEqual(["true", "false"]);
  });

  it("ends a terminal session before removing its tab", async () => {
    render(<WorkFilesInspector detail={detail("chat_first", "terminal_first")} projects={[]} active />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));

    fireEvent.click(screen.getByRole("button", { name: "Close terminal_first tab" }));

    // Hamed 2026-12-13: the Studio end card, shown inside the chat's side panel it belongs to, not a centred modal.
    const card = screen.getByRole("alertdialog", { name: "End terminal_first?" });
    expect(card.closest("[data-work-files-inspector]")).not.toBeNull();
    expect(card.textContent).toContain("Its terminal session stops.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useConnection.getState().api?.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "End" }));

    await waitFor(() => expect(useConnection.getState().api?.delete).toHaveBeenCalledWith(
      `/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${refKey("terminal_first").split(":")[1]}`,
    ));
    await waitFor(() => expect(screen.queryByRole("tab", { name: "terminal_first" })).toBeNull());
  });

  it("keeps tabs opened while a confirmed terminal stop is pending", async () => {
    let finishDelete!: () => void;
    const deletion = new Promise<void>((resolve) => { finishDelete = resolve; });
    vi.mocked(useConnection.getState().api!.delete).mockImplementation(async () => { await deletion; return {} as never; });
    render(<WorkFilesInspector detail={detail("chat_pending_stop", "terminal_first")} projects={[]} active />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));
    fireEvent.click(screen.getByRole("button", { name: "Close terminal_first tab" }));
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Side chat" }));
    expect(screen.getByRole("tab", { name: "Side chat" })).toBeTruthy();

    await act(async () => finishDelete());

    await waitFor(() => expect(screen.queryByRole("tab", { name: "terminal_first" })).toBeNull());
    expect(screen.getByRole("tab", { name: "Side chat" }).getAttribute("aria-selected")).toBe("true");
  });

  it("retains a failed terminal stop confirmation and retries without reopening it", async () => {
    const stop = vi.mocked(useConnection.getState().api!.delete);
    stop.mockRejectedValueOnce(new Error("Stop unavailable")).mockResolvedValueOnce({} as never);
    render(<WorkFilesInspector detail={detail("chat_retry_stop", "terminal_first")} projects={[]} active />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));
    fireEvent.click(screen.getByRole("button", { name: "Close terminal_first tab" }));
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    await screen.findByText("It could not be ended. Try again.");
    expect(screen.getByRole("tab", { name: "terminal_first", hidden: true })).toBeTruthy();
    const retry = screen.getByRole("button", { name: "End" });
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("tab", { name: "terminal_first" })).toBeNull());
    expect(stop).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before stopping a restored terminal while session discovery is pending", () => {
    useConnection.setState({ userId: "user_test" });
    useCodingAgentWorkspace.setState({ status: "loading", summary: null });
    const key = chatInspectorLayoutKey("user_test", "primary", "chat_restored");
    useChatInspectorLayout.getState().update(key, {
      selectedTabId: `terminal:${refKey("terminal_first")}`,
      openTabIds: ["files", `terminal:${refKey("terminal_first")}`],
    });
    render(<WorkFilesInspector detail={detail("chat_restored", "terminal_first")} projects={[]} active />);

    fireEvent.click(screen.getByRole("button", { name: `Close ${refKey("terminal_first")} tab` }));

    expect(screen.getByRole("alertdialog", { name: `End ${refKey("terminal_first")}?` })).toBeTruthy();
    expect(useConnection.getState().api?.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.getByRole("tab", { name: refKey("terminal_first") })).toBeTruthy();
    expect(useConnection.getState().api?.delete).not.toHaveBeenCalled();
  });

  it.each([{key:"s"},{key:"ß",code:"KeyS"}])("opens side chat from the inspector shortcut without creating a main turn (%o)", (event) => {
    render(<WorkFilesInspector detail={detail("chat_shortcut")} projects={[]} active />);
    fireEvent.keyDown(window, { ...event, metaKey: true, altKey: true });
    expect(screen.getByRole("tab", { name: "Side chat" }).getAttribute("aria-selected")).toBe("true");
    expect(useConnection.getState().api!.post).not.toHaveBeenCalled();
  });

  // Hamed 2026-12-13: New terminal comes from the + tab only; the terminal header just names its folder.
  it("provides a terminal header and creates another session from the + tab without closing the existing one", async () => {
    render(<WorkFilesInspector detail={detail("chat_header", "live")} projects={[]} initialTerminal={{ chatId: "chat_header", session: { ...terminal("live"), id: refKey("live") } }} />);
    fireEvent.click(await screen.findByRole("tab", { name: "live" }));
    expect(screen.getByLabelText("Terminal working directory").textContent).toBe("~");
    expect(terminalViewMock.props.at(-1)).toMatchObject({ controlsHost: null });
    expect(screen.queryByRole("button", { name: "New terminal" })).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "New terminal" }));
    await waitFor(() => expect(useConnection.getState().api!.post).toHaveBeenCalled());
    expect(screen.queryByRole("dialog", { name: "Stop this terminal?" })).toBeNull();
  });

  it("shows the file list alone until a preview opens and hides it for Terminal", async () => {
    render(<WorkFilesInspector detail={detail("chat_first", "terminal_first")} projects={[]} active />);

    expect(screen.getByRole("region", { name: "Files" })).toBeTruthy();
    expect(screen.queryByRole("separator", { name: "Resize file list" })).toBeNull();

    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));

    expect(screen.queryByRole("region", { name: "Files" })).toBeNull();
    expect(screen.queryByRole("separator", { name: "Resize file list" })).toBeNull();
    expect(screen.getByTestId("work-terminal").getAttribute("data-active")).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    expect(await screen.findByRole("region", { name: "Files" })).toBeTruthy();
    expect(screen.queryByRole("separator", { name: "Resize file list" })).toBeNull();
  });

  it("resizes the file tree above a full-width preview with an accessible divider", async () => {
    const { chatDetail, project } = projectDetail("chat_first");
    const { container } = render(<WorkFilesInspector detail={chatDetail} projects={[project]} active />);

    fireEvent.click(await screen.findByRole("button", { name: "Open file README.md" }));
    await screen.findByText("README");

    const panes = container.querySelector('[data-layout="split"]');
    expect(panes?.classList.contains("flex-col")).toBe(true);
    expect(panes?.children[0]?.getAttribute("aria-label")).toBe("Files");
    expect(panes?.children[2]?.querySelector('[aria-label="File preview"]')).not.toBeNull();
    const divider = screen.getByRole("separator", { name: "Resize file list" });
    expect(divider.getAttribute("aria-orientation")).toBe("horizontal");
    expect(divider.getAttribute("aria-valuenow")).toBe("300");
    fireEvent.keyDown(divider, { key: "ArrowDown" });
    expect(screen.getByRole("separator", { name: "Resize file list" }).getAttribute("aria-valuenow")).toBe("316");
  });

  it("keeps a usable preview when the inspector becomes narrower", async () => {
    const { chatDetail, project } = projectDetail("chat_first");
    render(<WorkFilesInspector detail={chatDetail} projects={[project]} active />);

    fireEvent.click(await screen.findByRole("button", { name: "Open file README.md" }));
    await screen.findByText("README");

    const callback = resizeObserverCallbacks.at(-1);
    expect(callback).toBeTypeOf("function");
    act(() => callback?.([{
      contentRect: { height: 360 },
    } as unknown as ResizeObserverEntry], {} as ResizeObserver));

    expect(screen.getByRole("separator", { name: "Resize file list" }).getAttribute("aria-valuenow")).toBe("192");
  });

  it("keeps one permanent Files tab and reselects it from the add menu", () => {
    render(<WorkFilesInspector detail={detail("chat_reopen", "terminal_first")} projects={[]} active />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));
    expect(screen.queryByRole("button", { name: "Close Files tab" })).toBeNull();

    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Files" }));

    expect(screen.getAllByRole("tab", { name: "Files" })).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
  });

  it("previews Project files in one Files tab beside an expandable folder tree", async () => {
    const project: Project = { id: "project_stable", slug: "matrix-os", name: "Matrix OS", kind: "github" };
    const chatDetail = detail("chat_project");
    chatDetail.record = { ...chatDetail.record, projectId: project.id };
    chatDetail.runs = chatDetail.runs.map((run) => ({
      ...run,
      executionRoot: { kind: "worktree" as const, projectId: project.id, worktreeId: "wt_owned" },
    }));
    window.operator.invoke = vi.fn(async (channel: string, request?: unknown) => {
      if (channel === "runtime:browse-files") {
        const path = (request as { path?: string } | undefined)?.path;
        return {
          directory: { kind: "directory", ...(path ? { path } : {}) },
          entries: { items: path === "src" ? [
            { path: "src/alpha.txt", kind: "file", sizeBytes: 5 },
            { path: "src/beta.txt", kind: "file", sizeBytes: 4 },
          ] : [{ path: "src", kind: "directory" }] },
        };
      }
      if (channel === "runtime:get-file-content") {
        const path = (request as { path: string }).path;
        return {
          metadata: { path, kind: "file", sizeBytes: path.length, etag: `etag_${path}`, updatedAt: NOW },
          content: path === "src/alpha.txt" ? "alpha" : "beta",
          encoding: "utf8",
          truncated: false,
          limitBytes: 65_536,
        };
      }
      return { ok: true };
    }) as typeof window.operator.invoke;

    const { container } = render(<WorkFilesInspector detail={chatDetail} projects={[project]} active />);
    expect(container.querySelector('[data-layout="files-only"]')).not.toBeNull();
    expect(screen.getByRole("region", { name: "Files" })).toBeTruthy();

    const folder = await screen.findByRole("button", { name: "Expand folder src" });
    fireEvent.click(folder);
    fireEvent.click(await screen.findByRole("button", { name: "Open file src/alpha.txt" }));
    expect(container.querySelector('[data-layout="split"]')).not.toBeNull();
    expect(await screen.findByText("alpha")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open file src/beta.txt" }));
    expect(await screen.findByText("beta")).toBeTruthy();

    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("tab", { name: "Files" })).toHaveLength(1);
    expect(screen.queryByRole("tab", { name: "alpha.txt" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "beta.txt" })).toBeNull();
  });

  it("offers only the selected Chat binding and releases it when a file tab is selected", () => {
    render(<WorkFilesInspector detail={detail("chat_first", "terminal_first")} projects={[]} active />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    expect(screen.getByRole("menuitem", { name: "Open terminal terminal_first" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open terminal terminal_unrelated" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));

    expect(screen.getByTestId("work-terminal").getAttribute("data-chat")).toBe("chat_first");
    expect(screen.getByTestId("work-terminal").getAttribute("data-active")).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    expect(terminalViewMock.props.at(-1)?.active).toBe(false);
  });

  it("exposes a labeled close control for responsive Work layouts", () => {
    const onClose = vi.fn();
    render(
      <WorkFilesInspector
        detail={detail("chat_first")}
        projects={[]}
        active
        onClose={onClose}
        closeLabel="Back to chat"
      />,
    );

    const close = screen.getByRole("button", { name: "Back to chat" });
    close.focus();
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("deactivates and resets the embedded terminal when Work or the selected Chat changes", () => {
    const view = render(<WorkFilesInspector detail={detail("chat_first", "terminal_first")} projects={[]} active />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));

    view.rerender(<WorkFilesInspector detail={detail("chat_first", "terminal_first")} projects={[]} active={false} />);
    expect(terminalViewMock.props.at(-1)?.active).toBe(false);

    view.rerender(<WorkFilesInspector detail={detail("chat_second", "terminal_second")} projects={[]} active />);
    expect(screen.queryByTestId("work-terminal")).toBeNull();
    expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    expect(screen.getByRole("menuitem", { name: "Open terminal terminal_second" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open terminal terminal_first" })).toBeNull();
  });

  it("refreshes a stale live registry when a new binding arrives on the open Terminal tab", async () => {
    let releaseBindingRefresh!: () => void;
    const bindingRefresh = new Promise<void>((resolve) => { releaseBindingRefresh = resolve; });
    const refresh = vi.fn(async () => {
      if (refresh.mock.calls.length !== 1) return;
      await bindingRefresh;
      useCodingAgentWorkspace.setState({
        status: "ready",
        summary: summary([terminal("terminal_new")]),
        summaryRevision: useCodingAgentWorkspace.getState().summaryRevision + 1,
      });
    });
    useCodingAgentWorkspace.setState({ status: "ready", summary: summary([terminal("terminal_first")]), refresh });
    const view = render(<WorkFilesInspector detail={detail("chat_live", "terminal_first")} projects={[]} active />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal terminal_first" }));
    expect(refresh).not.toHaveBeenCalled();

    view.rerender(<WorkFilesInspector detail={detail("chat_live", "terminal_new")} projects={[]} active />);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

    await act(async () => releaseBindingRefresh());
    fireEvent.pointerDown(screen.getByRole("button", { name: "Add inspector tab" }), { button: 0, ctrlKey: false });
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Open terminal terminal_new" })).toBeTruthy());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("bounds live-registry retries and cancels them when the inspector unmounts", async () => {
    vi.useFakeTimers();
    try {
      const refresh = vi.fn(async () => undefined);
      useCodingAgentWorkspace.setState({ status: "ready", summary: summary([]), refresh });
      const view = render(
        <WorkFilesInspector detail={detail("chat_retry", "terminal_pending")} projects={[]} active />,
      );

      await act(async () => undefined);
      await act(async () => { await vi.runAllTimersAsync(); });

      expect(refresh).toHaveBeenCalledTimes(4);
      expect(vi.getTimerCount()).toBe(0);
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });


it('retains an unsent native side question through inspector tab switches',async()=>{
 const connection=useConnection.getState();
 const client={getSideChat:vi.fn(async()=>({threadId:null,messages:[]})),createSideChat:vi.fn(),askSideChat:vi.fn()} as unknown as CanonicalChatClient;
 render(<CanonicalChatClientProvider api={connection.api} client={client} runtimeSlot={connection.runtimeSlot} authGeneration={connection.authGeneration}><SideChatDraftContext.Provider value={{pending:null,request:vi.fn(),consume:vi.fn()}}><WorkFilesInspector detail={detail('chat_side_draft')} projects={[]} active/></SideChatDraftContext.Provider></CanonicalChatClientProvider>);
 fireEvent.click(screen.getByRole('button',{name:'Add inspector tab'}));fireEvent.click(screen.getByRole('button',{name:/Side chat/}));
 await waitFor(() => expect(screen.queryByText('Loading side chat…')).toBeNull());
 fireEvent.change(screen.getByRole('textbox',{name:'Ask side chat'}),{target:{value:'Unsent question'}});
 fireEvent.click(screen.getByRole('tab',{name:'Files'}));fireEvent.click(screen.getByRole('tab',{name:'Side chat'}));
 expect((screen.getByRole('textbox',{name:'Ask side chat'}) as HTMLTextAreaElement).value).toBe('Unsent question');
});

});
