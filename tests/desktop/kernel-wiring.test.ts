// @vitest-environment jsdom

import { wireDesktopNotificationRouting } from "../../desktop/src/renderer/src/lib/notification-routing";
import type { DesktopNotificationOpen } from "../../desktop/src/shared/notification-ipc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  switchKernelSession,
  wireKernel,
} from "../../desktop/src/renderer/src/lib/kernel-wiring";
import { useBoard } from "../../desktop/src/renderer/src/stores/board";
import { useCodingAgentWorkspace } from "../../desktop/src/renderer/src/stores/coding-agent-workspace";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useHermesChat } from "../../desktop/src/renderer/src/stores/hermes-chat";
import { useProjectView } from "../../desktop/src/renderer/src/stores/project-view";
import { useProjectWorkspaces } from "../../desktop/src/renderer/src/stores/project-workspaces";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { useThreads } from "../../desktop/src/renderer/src/stores/threads";
import {
  resetDesktopIconsRuntime,
  useDesktopIcons,
} from "../../desktop/src/renderer/src/stores/desktop-icons";
import { createDefaultOsViewDocument } from "@matrix-os/contracts";

type MockKernelSocket = {
  subscribe: ReturnType<typeof vi.fn>;
  onStateChange: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
};

function codingAgentAttentionSummaryFixture() {
  return {
    runtime: { id: "rt_primary", label: "Primary", status: "available" },
    capabilities: [],
    providers: [],
    projects: { items: [], hasMore: false, limit: 20 },
    activeThreads: { items: [], hasMore: false, limit: 20 },
    attentionThreads: {
      items: [
        {
          id: "thread_approval",
          providerId: "codex",
          title: "Approve deployment",
          status: "waiting_for_approval",
          attention: "approval_required",
          createdAt: "2026-07-06T00:00:00.000Z",
          updatedAt: "2026-07-06T00:01:00.000Z",
        },
        {
          id: "thread_failed",
          providerId: "codex",
          title: "Repair failed run",
          status: "failed",
          attention: "failed",
          createdAt: "2026-07-06T00:00:00.000Z",
          updatedAt: "2026-07-06T00:02:00.000Z",
        },
      ],
      hasMore: false,
      limit: 20,
    },
    terminalWorkspaces: { items: [], hasMore: false, limit: 20 },
    recentActivity: { items: [], hasMore: false, limit: 20 },
    limits: {
      maxPromptBytes: 16384,
      maxAttachmentCount: 8,
      maxTerminalInputBytes: 8192,
      maxListItems: 20,
    },
    serverTime: "2026-07-06T00:03:00.000Z",
  };
}

const kernelSocketMocks = vi.hoisted(() => ({
  instances: [] as MockKernelSocket[],
}));

vi.mock("../../desktop/src/renderer/src/lib/kernel-socket", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../desktop/src/renderer/src/lib/kernel-socket")>();
  return {
    ...actual,
    KernelSocket: vi.fn().mockImplementation(function MockKernelSocketConstructor() {
      const instance: MockKernelSocket = {
        subscribe: vi.fn(() => () => undefined),
        onStateChange: vi.fn(() => () => undefined),
        send: vi.fn(),
        connect: vi.fn(),
        dispose: vi.fn(),
      };
      kernelSocketMocks.instances.push(instance);
      return instance;
    }),
  };
});

describe("kernel wiring", () => {
  let notificationClick: ((payload: DesktopNotificationOpen) => void) | null = null;

  beforeEach(() => {
    notificationClick = null;
    kernelSocketMocks.instances.length = 0;
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: null,
    });
    useTabs.setState({ tabs: [], activeTabId: null });
    useBoard.setState({ projects: [], activeProjectSlug: null });
    useProjectView.setState({ entries: {}, runtimeScope: null });
    useProjectWorkspaces.setState({ entries: {} });
    useThreads.setState({ threads: [], activeThreadId: null });
    useHermesChat.setState(useHermesChat.getInitialState(), true);
    resetDesktopIconsRuntime();
    useDesktopIcons.setState({ icons: [], loaded: false });
    useCodingAgentWorkspace.setState({
      status: "idle",
      summary: null,
      error: null,
      reviewsStatus: "idle",
      reviews: null,
      reviewsError: null,
      selectedReviewId: null,
      reviewSnapshotStatus: "idle",
      reviewSnapshot: null,
      reviewSnapshotError: null,
      createStatus: "idle",
      createError: null,
      activeThreadId: null,
    });
    window.operator = {
      invoke: vi.fn().mockResolvedValue(undefined),
      on: vi.fn((channel: string, callback: (payload: unknown) => void) => {
        if (channel === "notification:clicked") {
          notificationClick = callback as (payload: DesktopNotificationOpen) => void;
        }
        return () => undefined;
      }),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("routes app tasks through the kernel socket without changing the active chat", () => {
    const cleanup = wireKernel();
    const handler = vi.mocked(window.operator.on).mock.calls.find(([channel]) => channel === "app:generate")?.[1];
    expect(handler).toBeTypeOf("function");
    const before = useHermesChat.getState();
    handler!({ app: "brain", context: "Read my notes", authGeneration: 0, runtimeSlot: "primary" });
    const sent = kernelSocketMocks.instances[0].send;
    expect(sent).toHaveBeenCalledWith({ type: "message", text: "[App: brain] Read my notes", requestId: expect.any(String) });
    expect(useHermesChat.getState()).toBe(before);
    handler!({ app: "brain", context: "wrong computer", authGeneration: 0, runtimeSlot: "other" });
    useConnection.setState({ runtimeSlot: "other" });
    handler!({ app: "brain", context: "retired computer", authGeneration: 0, runtimeSlot: "primary" });
    handler!({ app: "brain", context: "retired account", authGeneration: 1, runtimeSlot: "primary" });
    expect(sent).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("tracks an app task separately when another thread is waiting for kernel init", () => {
    const other = useThreads.getState().startThread({ text: "Other task", requestId: "other-request" });
    useThreads.getState().setActiveThread(other.id);
    const cleanup = wireKernel();
    const handler = vi.mocked(window.operator.on).mock.calls.find(([channel]) => channel === "app:generate")![1];
    handler({ app: "brain", context: "Read my notes", authGeneration: 0, runtimeSlot: "primary" });
    const socket = kernelSocketMocks.instances[0];
    const request = socket.send.mock.calls[0][0];
    const receive = socket.subscribe.mock.calls[0][0];
    receive({ type: "kernel:init", requestId: request.requestId, sessionId: "app-session" });
    receive({ type: "kernel:result", requestId: request.requestId, data: {} });
    const state = useThreads.getState();
    expect(state.threads.find((thread) => thread.id === other.id)?.sessionId).toBeNull();
    expect(state.activeThreadId).toBe(other.id);
    expect(state.threads.find((thread) => thread.requestId === request.requestId)).toMatchObject({ sessionId: "app-session", status: "done" });
    cleanup();
  });

  it("opens the notified coding-agent thread inside its project tab", async () => {
    const loadThreadSnapshot = vi.fn().mockResolvedValue(undefined);
    useCodingAgentWorkspace.setState({ loadThreadSnapshot });
    useBoard.setState({ projects: [{ slug: "matrix-os", name: "Matrix OS" }] });
    useConnection.setState({ status: "signed-in" });
    const cleanup = wireDesktopNotificationRouting();

    expect(notificationClick).not.toBeNull();
    notificationClick?.({ target: { type: "thread", threadId: "thread_alpha" } });

    // Routing now resolves the thread's project through the runtime when
    // nothing local knows it, so the tab lands on a later microtask.
    await vi.waitFor(() => expect(loadThreadSnapshot).toHaveBeenCalledWith("thread_alpha"));
    const tabs = useTabs.getState();
    const active = tabs.tabs.find((tab) => tab.id === tabs.activeTabId);
    expect(active).toMatchObject({ kind: "work", workRoute: "project", projectSlug: "matrix-os" });
    expect(useProjectView.getState().viewFor("matrix-os")).toBe("chats");
    expect(useProjectView.getState().selectedThreadFor("matrix-os")).toBe("thread_alpha");

    cleanup();
  });

  it("opens the exact canonical notification target and drops clicks from another generation", () => {
    useConnection.setState({ status: "signed-in", runtimeSlot: "qa", authGeneration: 3 });
    const cleanup = wireDesktopNotificationRouting();
    notificationClick?.({ target: { type: "chat", chatId: "chat_exact_approval" }, session: { runtimeSlot: "qa", authGeneration: 3 } });
    notificationClick?.({ target: { type: "chat", chatId: "chat_stale" }, session: { runtimeSlot: "qa", authGeneration: 2 } });
    const tabs = useTabs.getState();
    expect(tabs.tabs.find(tab => tab.id === tabs.activeTabId)).toMatchObject({ workRoute: "chat", chatId: "chat_exact_approval", chatView: "conversation" });
    cleanup();
  });

  it("routes a kernel-thread notification to the chat tab without touching the coding-agent store", () => {
    const loadThreadSnapshot = vi.fn().mockResolvedValue(undefined);
    useCodingAgentWorkspace.setState({ loadThreadSnapshot });
    useThreads.setState({
      threads: [
        {
          id: "thread-1000-1",
          requestId: "request-1",
          sessionId: null,
          taskId: null,
          title: "Kernel run",
          status: "done",
          transcript: [],
          unread: true,
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      ],
      activeThreadId: null,
    });
    useConnection.setState({ status: "signed-in" });
    const cleanup = wireDesktopNotificationRouting();

    notificationClick?.({ target: { type: "thread", threadId: "thread-1000-1" } });

    expect(useThreads.getState().activeThreadId).toBe("thread-1000-1");
    expect(loadThreadSnapshot).not.toHaveBeenCalled();
    expect(useCodingAgentWorkspace.getState().activeThreadId).toBeNull();
    const tabs = useTabs.getState();
    expect(tabs.tabs.find((tab) => tab.id === tabs.activeTabId)).toMatchObject({
      kind: "work",
      workRoute: "chat",
    });

    cleanup();
  });

  it("reattaches the selected Hermes conversation without replaying completed output", () => {
    useHermesChat.setState({ sessionId: "conversation-live", view: "conversation" });
    const cleanup = wireKernel();
    const instance = kernelSocketMocks.instances[0]!;
    const onState = instance.onStateChange.mock.calls[0]?.[0] as (state: string) => void;

    onState("connected");

    expect(instance.send).toHaveBeenCalledWith({
      type: "switch_session",
      sessionId: "conversation-live",
      replayCompleted: false,
    });
    cleanup();
  });

  it("refreshes canonical history when a suppressed completed replay requires it", async () => {
    const refreshConversationHistory = vi.fn().mockResolvedValue(true);
    const api = { get: vi.fn() } as never;
    useConnection.setState({ api });
    useHermesChat.setState({
      sessionId: "conversation-live",
      view: "conversation",
      refreshConversationHistory,
    });
    const cleanup = wireKernel();
    const handleMessage = kernelSocketMocks.instances[0]?.subscribe.mock.calls[0]?.[0] as (
      msg: unknown,
    ) => void;

    handleMessage({
      type: "session:switched",
      sessionId: "conversation-live",
      historyRefreshRequired: true,
    });

    await vi.waitFor(() => expect(refreshConversationHistory).toHaveBeenCalledWith(
      api,
      "conversation-live",
    ));
    cleanup();
  });

  it("reloads a newer Desktop icon revision after an OS-view invalidation", async () => {
    const sushiIcon = { path: "apps/sushi-counter/index.html", x: 20, y: 480 };
    const api = {
      get: vi.fn().mockResolvedValue({
        revision: 7,
        document: {
          ...createDefaultOsViewDocument(),
          desktop: { windows: [], icons: [sushiIcon] },
        },
        updatedAt: "2026-09-08T12:00:00.000Z",
      }),
    };
    useConnection.setState({ api: api as never });
    const cleanup = wireKernel();
    const handleMessage = kernelSocketMocks.instances[0]?.subscribe.mock.calls[0]?.[0] as (
      msg: unknown,
    ) => void;

    handleMessage({
      type: "os-view:changed",
      revision: 7,
      updatedAt: "2026-09-08T12:00:00.000Z",
    });

    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/os-view-state"));
    await vi.waitFor(() => expect(useDesktopIcons.getState().icons).toEqual([sushiIcon]));
    cleanup();
  });

  it("marks an explicitly hydrated session so completed events are not replayed", () => {
    const cleanup = wireKernel();
    const instance = kernelSocketMocks.instances[0]!;

    expect(switchKernelSession("conversation-history", { replayCompleted: false })).toBe(true);
    expect(instance.send).toHaveBeenCalledWith({
      type: "switch_session",
      sessionId: "conversation-history",
      replayCompleted: false,
    });

    cleanup();
  });

  it("refreshes the persistent index after the selected Hermes run settles", async () => {
    const get = vi.fn().mockResolvedValue([]);
    useConnection.setState({ api: { get } as never });
    useHermesChat.setState({
      sessionId: "conversation-live",
      view: "conversation",
      status: "streaming",
      activeRequestId: "request-live",
    });
    const cleanup = wireKernel();
    const handleMessage = kernelSocketMocks.instances[0]?.subscribe.mock.calls[0]?.[0] as (
      msg: unknown,
    ) => void;

    handleMessage({
      type: "kernel:result",
      data: {},
      sessionId: "conversation-live",
      requestId: "request-live",
      eventId: "conversation-live:request-live:2",
    });

    await vi.waitFor(() => expect(get).toHaveBeenCalledWith("/api/conversations"));
    expect(useHermesChat.getState().status).toBe("idle");
    cleanup();
  });

  it("routes a stale kernel-format notification to the chat tab with no selection", () => {
    const loadThreadSnapshot = vi.fn().mockResolvedValue(undefined);
    useCodingAgentWorkspace.setState({ loadThreadSnapshot });
    useConnection.setState({ status: "signed-in" });
    const cleanup = wireDesktopNotificationRouting();

    notificationClick?.({ target: { type: "thread", threadId: "thread-999-9" } });

    expect(useThreads.getState().activeThreadId).toBeNull();
    expect(loadThreadSnapshot).not.toHaveBeenCalled();
    const tabs = useTabs.getState();
    expect(tabs.tabs.find((tab) => tab.id === tabs.activeTabId)).toMatchObject({
      kind: "work",
      workRoute: "chat",
    });

    cleanup();
  });

  it("treats the selected kernel thread as focused while the Work Chat route is active", () => {
    useThreads.setState({
      threads: [
        {
          id: "thread-1000-1",
          requestId: "request-1",
          sessionId: null,
          taskId: null,
          title: "Kernel run",
          status: "running",
          transcript: [],
          unread: false,
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      ],
      activeThreadId: "thread-1000-1",
    });
    useTabs.getState().openTab({ kind: "chat", title: "Hermes", closable: false });
    expect(useTabs.getState().tabs[0]).toMatchObject({ kind: "work", workRoute: "chat" });
    const cleanup = wireKernel();
    const invoke = window.operator.invoke as ReturnType<typeof vi.fn>;
    invoke.mockClear();
    const handleMessage = kernelSocketMocks.instances[0]?.subscribe.mock.calls[0]?.[0] as (
      msg: unknown,
    ) => void;

    handleMessage({ type: "kernel:result", data: {}, requestId: "request-1" });

    const updated = useThreads.getState().threads[0];
    expect(updated?.status).toBe("done");
    expect(updated?.unread).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith("notify", expect.anything());

    cleanup();
  });

  it("marks the selected kernel thread unread and notifies when another tab is active", () => {
    useThreads.setState({
      threads: [
        {
          id: "thread-1000-1",
          requestId: "request-1",
          sessionId: null,
          taskId: null,
          title: "Kernel run",
          status: "running",
          transcript: [],
          unread: false,
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      ],
      activeThreadId: "thread-1000-1",
    });
    useTabs.getState().openTab({ kind: "home", title: "Home", closable: false });
    const cleanup = wireKernel();
    const invoke = window.operator.invoke as ReturnType<typeof vi.fn>;
    invoke.mockClear();
    const handleMessage = kernelSocketMocks.instances[0]?.subscribe.mock.calls[0]?.[0] as (
      msg: unknown,
    ) => void;

    handleMessage({ type: "kernel:result", data: {}, requestId: "request-1" });

    const updated = useThreads.getState().threads[0];
    expect(updated?.status).toBe("done");
    expect(updated?.unread).toBe(true);
    expect(invoke).toHaveBeenCalledWith("notify", expect.objectContaining({ threadId: "thread-1000-1", kind: "done" }));

    cleanup();
  });

  it("does not let legacy task attention overwrite the Chat Dock badge", () => {
    const cleanup = wireKernel();
    const invoke = window.operator.invoke as ReturnType<typeof vi.fn>;
    useCodingAgentWorkspace.setState({ summary: codingAgentAttentionSummaryFixture() });
    expect(invoke.mock.calls.some(([channel]) => channel === "badge:set")).toBe(false);
    cleanup();
  });
});
