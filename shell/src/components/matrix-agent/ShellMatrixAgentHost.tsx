"use client";

import { useMemo, type ReactNode } from "react";
import { MatrixAgentOverlay, MinimizedRabbit, matrixAgentStore, overlayTalkAction, useMatrixAgentShortcut, type MatrixAgentView } from "@matrix-os/ui/matrix-agent";
import { ShellMatrixAgentPanel } from "./ShellMatrixAgentPanel";
import { openTarget, useShellMatrixAgentFeed } from "./shell-matrix-agent-feed";
import { useActiveTalkController, useTalkNotice } from "@matrix-os/ui/voice";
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
  showMinimizedRabbit?: boolean;
  onboardingContent?: ReactNode;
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

function EnabledHost({ view, showMinimizedRabbit = true, onboardingContent, chat, openChat, openModelSettings }: HostProps) {
  useShellMatrixAgentFeed();
  useMatrixAgentShortcut();
  // No reset on unmount: Web Desktop and Web Mobile swap hosts on a resize or rotation, and the
  // draft carries across. Sign-out and computer switches reload the page, which clears the store.
  const port = useMemo(() => (chat ? createShellMatrixAgentPort(chat, openChat) : null), [chat, openChat]);
  const messages = chat?.messages;
  const transcript = useMemo(() => overlayTranscript(messages ?? []), [messages]);
  const talk = useActiveTalkController();
  const talkNotice = useTalkNotice();
  const startTalk = useMemo(() => overlayTalkAction(talk, () => matrixAgentStore.close()), [talk]);
  const body = port ? { port, onboardingContent, transcript, working: chat?.busy ?? false, onChangeModel: openModelSettings, onTalk: startTalk, talkNotice } : null;
  return <>
    {showMinimizedRabbit && view !== "studio" ? <MinimizedRabbit view={view} zIndex={SHELL_Z_INDEX.matrixAgent} onOpenTarget={openTarget} /> : null}
    {body && <MatrixAgentOverlay {...body} zIndex={SHELL_Z_INDEX.matrixAgent} />}
    {body && view === "studio" && <ShellMatrixAgentPanel {...body} />}
  </>;
}
