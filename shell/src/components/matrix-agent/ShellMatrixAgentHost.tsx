"use client";

import { useEffect } from "react";
import { MinimizedRabbit, useMatrixAgentInboxFeed, type AgentInboxTarget, type MatrixAgentView } from "@matrix-os/ui/matrix-agent";
import { getGatewayUrl } from "@/lib/gateway";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { openTerminalSession } from "@/lib/terminal-session-open";
import { useTerminalAgentEvents } from "@/stores/terminal-agent-events";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

async function loadSummary(): Promise<unknown> {
  const response = await fetch(`${getGatewayUrl()}/api/coding-agents/summary?include=recentThreads`, {
    signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Activity unavailable");
  return response.json();
}

/** Web has no coding-agent chat surface: items open their exact terminal tab, as the Desktop inbox does. */
function openTarget(target: AgentInboxTarget | undefined): void {
  const key = target?.kind === "terminal" ? target.key : target?.terminalKey;
  if (key) openTerminalSession(key);
}

/**
 * Mounted once per Web shell: feeds the one agent store that the top-bar rabbit,
 * the minimized rabbit and the overlay all read, and renders the minimized rabbit.
 */
export function ShellMatrixAgentHost({ view }: { view: MatrixAgentView }) {
  const enabled = useShellMatrixAgentEnabled();
  return enabled ? <EnabledHost view={view} /> : null;
}

function EnabledHost({ view }: { view: MatrixAgentView }) {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const retain = useTerminalAgentEvents((state) => state.retain);
  useEffect(() => retain(), [retain]);
  useMatrixAgentInboxFeed({ load: loadSummary, terminalTabs });
  return <MinimizedRabbit view={view} zIndex={SHELL_Z_INDEX.matrixAgent} onOpenTarget={openTarget} />;
}
