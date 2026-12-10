import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";

interface VisibleChat {
  ownerId: string;
  gatewayUrl: string;
  chatId: string;
  runActive: boolean;
}

const VisibleChatContext = createContext<VisibleChat | null>(null);
const ReportVisibleChatContext = createContext<React.Dispatch<React.SetStateAction<VisibleChat | null>> | null>(null);

export function VisibleNotificationChatProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<VisibleChat | null>(null);
  return (
    <ReportVisibleChatContext.Provider value={setView}>
      <VisibleChatContext.Provider value={view}>{children}</VisibleChatContext.Provider>
    </ReportVisibleChatContext.Provider>
  );
}

export function useVisibleNotificationChat() {
  return use(VisibleChatContext);
}

export function useReportVisibleNotificationChat(
  ownerId: string, gatewayUrl: string | null, chatId: string | null, runActive: boolean,
): void {
  const report = use(ReportVisibleChatContext);
  useLayoutEffect(() => {
    if (!report || !gatewayUrl || !chatId) return;
    const view = { ownerId, gatewayUrl, chatId, runActive };
    report(view);
    return () => report(current => current === view ? null : current);
  }, [report, ownerId, gatewayUrl, chatId, runActive]);
}
