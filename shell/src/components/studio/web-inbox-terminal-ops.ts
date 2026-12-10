import type { InboxTerminalOps } from "@matrix-os/ui/studio";
import { readStudioTerminalLogs, restartStudioTerminalTab } from "@/lib/studio-terminal-host";

/**
 * Inbox Open logs and Restart (WS-1) on the computer this Web document serves, through its gateway reader; a restarted
 * tab opens with `openTerminal` (the sidebar's opener for `workspaceId:tabId`).
 */
export function webInboxTerminalOps(openTerminal: (terminalRef: string) => void): InboxTerminalOps {
  return {
    logs: (target, signal) => readStudioTerminalLogs(target.workspaceId, target.tabId, target.incarnation, signal),
    restart: (target, requestId) => restartStudioTerminalTab(target.workspaceId, target.tabId, target.incarnation, requestId),
    openTab: (tab) => openTerminal(`${tab.workspaceId}:${tab.tabId}`),
  };
}
