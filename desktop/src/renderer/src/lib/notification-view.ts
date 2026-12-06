import { useEffect } from "react";
import { useConnection } from "../stores/connection";
import { invoke } from "./operator";

export function useDesktopNotificationView(chatId: string | null, hasActiveRun: boolean, signedIn: boolean) {
  const runtimeSlot = useConnection(state => state.runtimeSlot);
  const authGeneration = useConnection(state => state.authGeneration);
  useEffect(() => {
    if (!chatId || !signedIn || !window.operator) return;
    const report = (viewingChatId: string | null, runActiveInView: boolean) => {
      void invoke("notifications:view", { viewingChatId, runActiveInView, runtimeSlot, authGeneration }).catch((error: unknown) => {
        console.warn("[notifications] Chat visibility reporting unavailable", error instanceof Error ? error.name : "UnknownError");
      });
    };
    report(chatId, hasActiveRun);
    return () => report(null, false);
  }, [chatId, hasActiveRun, signedIn, runtimeSlot, authGeneration]);
}
