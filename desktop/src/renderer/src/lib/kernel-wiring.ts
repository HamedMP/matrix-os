import { RUNTIME_RECONNECTED_EVENT } from "./runtime-compatibility";
// Wires the singleton kernel socket into the stores: thread routing, board
// task events and native notifications.
import { invoke, onEvent } from "./operator";
import { KernelSocket, type KernelServerMessage } from "./kernel-socket";
import { createDefaultOsViewDesktopIcons } from "@matrix-os/contracts";
import { AppDataChangeSchema } from "@matrix-os/contracts/app-data";
import { useDesktopIcons } from "../stores/desktop-icons";
import type { ChatEvent } from "./chat";
import {
  useBoard,
  type TaskEventCreated,
  type TaskEventUpdated,
} from "../stores/board";
import { useConnection } from "../stores/connection";
import { useHermesChat } from "../stores/hermes-chat";
import { isWorkRoute, useTabs } from "../stores/tabs";
import { useThreads } from "../stores/threads";
import { openCodingAgentThread } from "./project-chat";
import { routeThreadNotification } from "../stores/unified-threads";

const KERNEL_CHAT_EVENT_TYPES = new Set([
  "kernel:init",
  "kernel:text",
  "kernel:tool_start",
  "kernel:tool_end",
  "kernel:result",
  "kernel:error",
  "kernel:aborted",
]);

let socket: KernelSocket | null = null;
let cleanupKernel: (() => void) | null = null;

type BoardTaskEvent = KernelServerMessage & (TaskEventCreated | TaskEventUpdated);

function isTaskEvent(msg: KernelServerMessage): msg is BoardTaskEvent {
  if (msg.type === "task:created") return "task" in msg;
  return (
    msg.type === "task:updated" &&
    typeof msg.taskId === "string" &&
    typeof msg.status === "string"
  );
}

export function getKernelSocket(): KernelSocket | null {
  return socket;
}

export function resetKernel(): void {
  if (cleanupKernel) {
    cleanupKernel();
    cleanupKernel = null;
  } else if (socket) {
    socket.dispose();
    socket = null;
  }
}

export function sendKernelMessage(msg: {
  text: string;
  sessionId?: string;
  requestId: string;
}): boolean {
  if (!socket) {
    console.warn("[kernel-wiring] cannot send kernel message before socket is connected");
    return false;
  }
  socket.send({ type: "message", text: msg.text, requestId: msg.requestId, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) });
  return true;
}

export function abortKernelRequest(requestId: string): boolean {
  if (!socket) {
    console.warn("[kernel-wiring] cannot abort kernel request before socket is connected");
    return false;
  }
  socket.send({ type: "abort", requestId });
  return true;
}

export function switchKernelSession(
  sessionId: string,
  options?: { replayCompleted?: boolean },
): boolean {
  if (!socket) {
    console.warn("[kernel-wiring] cannot switch kernel session before socket is connected");
    return false;
  }
  socket.send({
    type: "switch_session",
    sessionId,
    ...(options?.replayCompleted === undefined
      ? {}
      : { replayCompleted: options.replayCompleted }),
  });
  return true;
}

/** App views get `onDataChange` events through the trusted core, which knows which views show the app. */
function forwardAppDataChange(msg: KernelServerMessage): void {
  const change = AppDataChangeSchema.safeParse({ app: msg.app, key: msg.key });
  if (!change.success) return;
  void invoke("app:data-changed", change.data).catch((err: unknown) => {
    console.warn("[kernel-wiring] app data change forward failed:", err instanceof Error ? err.message : String(err));
  });
}

export function wireKernel(): () => void {
  const { platformHost, runtimeSlot, authGeneration } = useConnection.getState();
  if (cleanupKernel) {
    cleanupKernel();
    cleanupKernel = null;
  } else if (socket) {
    socket.dispose();
    socket = null;
  }
  socket = new KernelSocket({ baseUrl: platformHost, runtimeSlot });
  const activeSocket = socket;

  const unsubscribeMessages = activeSocket.subscribe((msg) => {
    if (msg.type === "os-view:changed") {
      const api = useConnection.getState().api;
      if (api) void useDesktopIcons.getState().load(api, createDefaultOsViewDesktopIcons());
    }
    if (msg.type === "data:change") forwardAppDataChange(msg);
    // A kernel thread is "focused" only when the Work Chat route (where ThreadView
    // renders) is active and it's the selected thread; otherwise completions
    // raise a notification.
    const tabsState = useTabs.getState();
    const activeTab = tabsState.tabs.find((tab) => tab.id === tabsState.activeTabId);
    const chatActive = isWorkRoute(activeTab, "chat");
    const focusedThreadId = chatActive ? useThreads.getState().activeThreadId : null;
    const { notification } = useThreads
      .getState()
      .handleKernelMessage(msg, { focusedThreadId });
    if (notification) {
      void invoke("notify", {
        threadId: notification.threadId,
        title: notification.title.slice(0, 80),
        body: notification.body.slice(0, 200),
        kind: notification.kind,
      }).catch((err: unknown) => {
        console.warn(
          "[kernel-wiring] notify failed:",
          err instanceof Error ? err.message : String(err),
        );
      });
    }
    if (isTaskEvent(msg)) {
      useBoard.getState().applyTaskEvent(msg);
    }
    // Feed the OS-agent conversation (it filters to its own request id).
    if (KERNEL_CHAT_EVENT_TYPES.has(msg.type)) {
      const handledByHermes = useHermesChat.getState().ingest(msg as unknown as ChatEvent);
      if (
        handledByHermes
        && (msg.type === "kernel:result" || msg.type === "kernel:error" || msg.type === "kernel:aborted")
      ) {
        const api = useConnection.getState().api;
        if (api) {
          void useHermesChat.getState().refreshConversations(api);
        }
      }
    }
    if (msg.type === "session:switched" && msg.historyRefreshRequired === true) {
      const api = useConnection.getState().api;
      if (api) {
        void useHermesChat.getState().refreshConversationHistory(api, msg.sessionId as string);
      }
    }
  });

  const unsubscribeState = activeSocket.onStateChange((state) => {
    if (state !== "connected") return;
    window.dispatchEvent(new Event(RUNTIME_RECONNECTED_EVENT));
    const selectedSessionId = useHermesChat.getState().sessionId;
    if (selectedSessionId) {
      activeSocket.send({
        type: "switch_session",
        sessionId: selectedSessionId,
        replayCompleted: false,
      });
    }
  });

  // Clicking a native notification focuses the thread on its own surface:
  // kernel threads render in the Chat tab, coding-agent threads open inside
  // their project tab's Chats view. Never select across store namespaces.
  const offNotificationClick = onEvent("notification:clicked", ({ threadId }) => {
    const route = routeThreadNotification(
      threadId,
      useThreads.getState().threads.map((thread) => thread.id),
    );
    if (route.target === "chat") {
      useThreads.getState().setActiveThread(route.select);
      useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
      return;
    }
    void openCodingAgentThread(route.select);
  });

  const offAppGenerate = onEvent("app:generate", (request) => {
    // Events from a closing app must never reach a newly selected computer.
    const current = useConnection.getState();
    if (request.runtimeSlot !== runtimeSlot || current.runtimeSlot !== runtimeSlot
      || request.authGeneration !== authGeneration || current.authGeneration !== authGeneration
      || current.status !== "signed-in") return;
    const text = `[App: ${request.app}] ${request.context}`;
    const requestId = crypto.randomUUID();
    // Register before dispatch so kernel:init cannot bind to another pending run.
    useThreads.getState().startThread({ text, requestId, title: `App: ${request.app}` });
    activeSocket.send({ type: "message", text, requestId });
  });

  activeSocket.connect();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    unsubscribeMessages();
    unsubscribeState();
    offNotificationClick();
    offAppGenerate();
    activeSocket.dispose();
    if (socket === activeSocket) socket = null;
    if (cleanupKernel === cleanup) cleanupKernel = null;
  };
  cleanupKernel = cleanup;
  // App windows that outlive this one wait for this before sending app actions here.
  void invoke("window:native-actions-ready", {}).catch((error: unknown) => {
    console.warn("[kernel-wiring] native action readiness unavailable", error instanceof Error ? error.name : "UnknownError");
  });
  return cleanup;
}
