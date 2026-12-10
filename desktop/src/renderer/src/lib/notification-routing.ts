import { openCodingAgentThread } from "./project-chat";
import { invoke, onEvent } from "./operator";
import { useConnection } from "../stores/connection";
import { useTabs } from "../stores/tabs";
import { useThreads } from "../stores/threads";
import { routeThreadNotification } from "../stores/unified-threads";
import type { DesktopNotificationOpen } from "../../../shared/notification-ipc";

export function wireDesktopNotificationRouting(): () => void {
  let active = true;
  const { runtimeSlot, authGeneration } = useConnection.getState();
  function open({ target, session }: DesktopNotificationOpen) {
    const current = useConnection.getState();
    if (!active || current.status !== "signed-in" || current.runtimeSlot !== runtimeSlot || current.authGeneration !== authGeneration
      || (session && (session.runtimeSlot !== runtimeSlot || session.authGeneration !== authGeneration))) return;
    if (target.type === "chat") {
      useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId: target.chatId,
        chatView: "conversation", closable: false });
      return;
    }
    const route = routeThreadNotification(target.threadId, useThreads.getState().threads.map(thread => thread.id));
    if (route.target === "chat") {
      useThreads.getState().setActiveThread(route.select);
      useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
    } else {
      void openCodingAgentThread(route.select).catch((error: unknown) => {
        console.warn("[notifications] Thread unavailable", error instanceof Error ? error.name : "UnknownError");
      });
    }
  }
  const dispose = onEvent("notification:clicked", open);
  void invoke("notifications:take-link", {}).then(({ link }) => { if (link) open(link); }).catch((error: unknown) => {
    console.warn("[notifications] Pending link unavailable", error instanceof Error ? error.name : "UnknownError");
  });
  return () => { active = false; dispose(); };
}
