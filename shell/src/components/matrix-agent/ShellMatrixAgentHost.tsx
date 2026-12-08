"use client";

import { useEffect, useMemo } from "react";
import { MatrixAgentOverlay, MinimizedRabbit, matrixAgentStore, useMatrixAgentInboxFeed, useMatrixAgentShortcut, type AgentInboxTarget, type MatrixAgentView } from "@matrix-os/ui/matrix-agent";
import { useActiveTalkController } from "@matrix-os/ui/voice";
import { ShellTalkLayer } from "../voice/ShellTalkLayer";
import type { ChatState } from "@/hooks/useChatState";
import { createShellMatrixAgentPort, overlayTranscript } from "./shell-matrix-agent-port";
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
interface HostProps {
  view: MatrixAgentView;
  chat?: ChatState;
  /** Opens or focuses the Chat window (`__chat__`). */
  openChat: () => void;
  /** Opens Settings on Agents & providers for "Matrix AI · Change". */
  openModelSettings: () => void;
}

export function ShellMatrixAgentHost(props: HostProps) {
  const enabled = useShellMatrixAgentEnabled();
  return enabled ? <EnabledHost {...props} /> : null;
}

function EnabledHost({ view, chat, openChat, openModelSettings }: HostProps) {
  const terminalTabs = useTerminalAgentEvents((state) => state.tabs);
  const retain = useTerminalAgentEvents((state) => state.retain);
  useEffect(() => retain(), [retain]);
  useMatrixAgentInboxFeed({ load: loadSummary, terminalTabs });
  useMatrixAgentShortcut();
  const port = useMemo(() => (chat ? createShellMatrixAgentPort(chat, openChat) : null), [chat, openChat]);
  const messages = chat?.messages;
  const transcript = useMemo(() => overlayTranscript(messages ?? []), [messages]);
  const talk = useActiveTalkController();
  const startTalk = useMemo(() => (talk ? () => { matrixAgentStore.close(); void talk.start("hands_free"); } : undefined), [talk]);
  return <>
    <MinimizedRabbit view={view} zIndex={SHELL_Z_INDEX.matrixAgent} onOpenTarget={openTarget} />
    {port ? <MatrixAgentOverlay port={port} zIndex={SHELL_Z_INDEX.matrixAgent} transcript={transcript} working={chat?.busy ?? false} onChangeModel={openModelSettings} onTalk={startTalk} /> : null}
    <ShellTalkLayer surface={view === "canvas" ? "web_canvas" : "web_desktop"} />
  </>;
}
