"use client";

import { useMemo } from "react";
import { AgentSheet, MobileRabbitFab } from "@matrix-os/ui/matrix-agent";
import { useActiveTalkController } from "@matrix-os/ui/voice";
import type { ChatState } from "@/hooks/useChatState";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { createShellMatrixAgentPort, overlayTranscript } from "./shell-matrix-agent-port";
import { useShellMatrixAgentFeed } from "./shell-matrix-agent-feed";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

interface MobileAgentProps {
  chat?: ChatState | null;
  openChat: () => void;
  bottomClearancePx?: number;
  showFloatingRabbit?: boolean;
}

/** Web Mobile agent sheet and the classic launcher's hold-to-talk entry. */
export function ShellMobileMatrixAgent(props: MobileAgentProps) {
  const enabled = useShellMatrixAgentEnabled();
  return enabled ? <EnabledMobileAgent {...props} /> : null;
}

function EnabledMobileAgent({ chat, openChat, bottomClearancePx, showFloatingRabbit = true }: MobileAgentProps) {
  useShellMatrixAgentFeed();
  const port = useMemo(() => (chat ? createShellMatrixAgentPort(chat, openChat) : null), [chat, openChat]);
  const messages = chat?.messages;
  const transcript = useMemo(() => overlayTranscript(messages ?? []), [messages]);
  const talk = useActiveTalkController();
  return <>
    {showFloatingRabbit && <MobileRabbitFab zIndex={SHELL_Z_INDEX.matrixAgent} bottomClearancePx={bottomClearancePx}
      onHoldStart={talk ? () => { void talk.hold(); } : undefined}
      onHoldEnd={talk ? () => talk.release() : undefined} />}
    {port ? <AgentSheet port={port} zIndex={SHELL_Z_INDEX.matrixAgent} transcript={transcript} working={chat?.busy ?? false} /> : null}
  </>;
}
