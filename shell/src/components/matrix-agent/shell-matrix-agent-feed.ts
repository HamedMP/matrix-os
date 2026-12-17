"use client";

import { useEffect } from "react";
import { useMatrixAgentInboxFeed, type AgentInboxTarget } from "@matrix-os/ui/matrix-agent";
import { getGatewayUrl } from "@/lib/gateway";
import { openTerminalSession } from "@/lib/terminal-session-open";
import { useTerminalAgentEvents } from "@/stores/terminal-agent-events";

async function loadSummary(): Promise<unknown> {
  const response = await fetch(`${getGatewayUrl()}/api/coding-agents/summary?include=recentThreads`, {
    signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Activity unavailable");
  return response.json();
}

/** Web has no coding-agent chat surface: items open their exact terminal tab, as the Desktop inbox does. */
export function openTarget(target: AgentInboxTarget | undefined): void {
  const key = target?.kind === "terminal" ? target.key : target?.terminalKey;
  if (key) openTerminalSession(key);
}

/** Feeds the one agent store from the runtime summary and live terminal agents. */
export function useShellMatrixAgentFeed(): void {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const retain = useTerminalAgentEvents((state) => state.retain);
  useEffect(() => retain(), [retain]);
  useMatrixAgentInboxFeed({ load: loadSummary, terminalTabs });
}

