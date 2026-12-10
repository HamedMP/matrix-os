import { agentRowTerminalTarget, type SidebarRow } from "@matrix-os/ui/studio";
import { openWebAgentRow } from "@/components/agents/open-web-agent-row";

/**
 * WS-4/D63: a sidebar, Inbox or scope-page agent row on another computer opens on that computer (a navigation to its
 * authorized gateway path with a terminal handoff), listed or not; this document never opens another computer's ids.
 * Returns true when it handled the row; this computer's rows open by ref as before.
 */
export function openWebStudioAgentRow(row: SidebarRow, thisComputerId: string): boolean {
  if (row.type !== "session" || row.computerId === thisComputerId) return false;
  const target = agentRowTerminalTarget(row);
  if (!target) return false;
  openWebAgentRow({ workspaceId: target.workspaceId, tabId: target.tabId }, target.runtimeSlot);
  return true;
}
