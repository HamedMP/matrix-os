import type { InboxTerminalOps } from "@matrix-os/ui/studio";
import { canReachStudioComputer, readStudioTerminalLogs, restartStudioTerminalTab } from "../../lib/studio-terminal-host";
import { openAgentTerminal } from "../agents/open-agent-terminal";

/**
 * Inbox Open logs and Restart (WS-1) on a Matrix computer this window reaches (the current one or another runtime slot,
 * through its computer client). This computer and SSH have no gateway terminals: null. A restarted tab opens on the
 * computer that accepted the restart.
 */
export function desktopInboxTerminalOps(computerId: string): InboxTerminalOps | null {
  if (!computerId.startsWith("computer:") || !canReachStudioComputer(computerId)) return null;
  const slot = computerId.slice("computer:".length);
  return {
    logs: (target, signal) => readStudioTerminalLogs(computerId, target, signal),
    restart: (target, requestId) => restartStudioTerminalTab(computerId, target, requestId),
    openTab: (tab) => { void openAgentTerminal({ kind: "terminal", workspaceId: tab.workspaceId, tabId: tab.tabId }, slot); },
  };
}
