"use client";

import { useMemo } from "react";
import { MatrixAgentOverlay, MinimizedRabbit, matrixAgentStore, useMatrixAgentShortcut, type MatrixAgentView } from "@matrix-os/ui/matrix-agent";
import { openTarget, useShellMatrixAgentFeed } from "./shell-matrix-agent-feed";
import { useActiveTalkController } from "@matrix-os/ui/voice";
import { ShellTalkLayer } from "../voice/ShellTalkLayer";
import type { ChatState } from "@/hooks/useChatState";
import { createShellMatrixAgentPort, overlayTranscript } from "./shell-matrix-agent-port";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { useShellMatrixAgentEnabled } from "./use-shell-matrix-agent-enabled";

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
  useShellMatrixAgentFeed();
  useMatrixAgentShortcut();
  // No reset on unmount: Web Desktop and Web Mobile swap hosts on a resize or rotation, and the
  // draft carries across. Sign-out and computer switches reload the page, which clears the store.
  const port = useMemo(() => (chat ? createShellMatrixAgentPort(chat, openChat) : null), [chat, openChat]);
  const messages = chat?.messages;
  const transcript = useMemo(() => overlayTranscript(messages ?? []), [messages]);
  const talk = useActiveTalkController();
  const startTalk = useMemo(() => (talk ? () => { matrixAgentStore.close(); void talk.start(); } : undefined), [talk]);
  return <>
    <MinimizedRabbit view={view} zIndex={SHELL_Z_INDEX.matrixAgent} onOpenTarget={openTarget} />
    {port ? <MatrixAgentOverlay port={port} zIndex={SHELL_Z_INDEX.matrixAgent} transcript={transcript} working={chat?.busy ?? false} onChangeModel={openModelSettings} onTalk={startTalk} /> : null}
    <ShellTalkLayer surface={view === "canvas" ? "web_canvas" : "web_desktop"} />
  </>;
}
