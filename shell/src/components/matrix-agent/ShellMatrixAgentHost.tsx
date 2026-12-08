"use client";

import { useEffect } from "react";
import { useMatrixAgentInboxFeed } from "@matrix-os/ui/matrix-agent";
import { getGatewayUrl } from "@/lib/gateway";
import { useTerminalAgentEvents } from "@/stores/terminal-agent-events";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

async function loadSummary(): Promise<unknown> {
  const response = await fetch(`${getGatewayUrl()}/api/coding-agents/summary?include=recentThreads`, {
    signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Activity unavailable");
  return response.json();
}

/**
 * Mounted once per Web shell: feeds the one agent store that the top-bar rabbit,
 * the minimized rabbit and the overlay all read.
 */
export function ShellMatrixAgentHost() {
  const enabled = useShellMatrixAgentEnabled();
  return enabled ? <EnabledHost /> : null;
}

function EnabledHost() {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const retain = useTerminalAgentEvents((state) => state.retain);
  useEffect(() => retain(), [retain]);
  useMatrixAgentInboxFeed({ load: loadSummary, terminalTabs });
  return null;
}
