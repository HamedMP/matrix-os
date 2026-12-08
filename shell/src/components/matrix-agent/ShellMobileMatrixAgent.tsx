"use client";

import { useMemo } from "react";
import { AgentSheet, MobileRabbitFab } from "@matrix-os/ui/matrix-agent";
import { useActiveTalkController } from "@matrix-os/ui/voice";
import type { ChatState } from "@/hooks/useChatState";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { ShellTalkLayer } from "../voice/ShellTalkLayer";
import { createShellMatrixAgentPort, overlayTranscript } from "./shell-matrix-agent-port";
import { useShellMatrixAgentFeed } from "./shell-matrix-agent-feed";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

/** Web Mobile Matrix agent (A4): rabbit button, half-height sheet, press and hold to talk. */
export function ShellMobileMatrixAgent({ chat, openChat, bottomClearancePx }: { chat?: ChatState | null; openChat: () => void; bottomClearancePx?: number }) {
  const enabled = useShellMatrixAgentEnabled();
  return enabled ? <EnabledMobileAgent chat={chat ?? undefined} openChat={openChat} bottomClearancePx={bottomClearancePx} /> : null;
}

function EnabledMobileAgent({ chat, openChat, bottomClearancePx }: { chat?: ChatState; openChat: () => void; bottomClearancePx?: number }) {
  useShellMatrixAgentFeed();
  const port = useMemo(() => (chat ? createShellMatrixAgentPort(chat, openChat) : null), [chat, openChat]);
  const messages = chat?.messages;
  const transcript = useMemo(() => overlayTranscript(messages ?? []), [messages]);
  const talk = useActiveTalkController();
  return <>
    <MobileRabbitFab zIndex={SHELL_Z_INDEX.matrixAgent} bottomClearancePx={bottomClearancePx}
      onHoldStart={talk ? () => { void talk.start("push_to_talk"); talk.capture("started"); } : undefined}
      onHoldEnd={talk ? () => talk.capture("stopped") : undefined} />
    {port ? <AgentSheet port={port} zIndex={SHELL_Z_INDEX.matrixAgent} transcript={transcript} working={chat?.busy ?? false} /> : null}
    <ShellTalkLayer surface="web_mobile" />
  </>;
}
