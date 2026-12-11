"use client";

import type { ComponentProps } from "react";
import { useEffect } from "react";
import { StudioViewMenuContext, usePublishStudioViewMenu, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { Desktop } from "@/components/Desktop";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { setWebStudioAvailable } from "@/lib/web-desktop-app-launch";
import { WebStudio, type WebStudioProps } from "./WebStudio";
import { useShellFlagLookup, useShellStudioFlags } from "./use-shell-studio-flags";
import { useWebStudioCommands } from "@/hooks/useWebStudioCommands";
import { AgentChatProvider } from "../agents/web-agent-chat";
import { consumeAgentTerminalHandoff } from "@/lib/agent-terminal-open";

const openStudio = () => useWebStudioShell.getState().setView("studio");

/**
 * Web Desktop / Web Canvas or Studio (R14). `Desktop.tsx` is not edited: when Studio is active this host
 * renders `WebStudio` instead. Flags off (or flipped off mid-session) → Desktop, prefs kept.
 */
type WebViewHostProps = ComponentProps<typeof Desktop> & Pick<WebStudioProps, "projectPageHost">;

export function WebViewHost(props: WebViewHostProps) {
  return <AgentChatProvider chat={props.chat}><WebViewHostBody {...props} /></AgentChatProvider>;
}

function WebViewHostBody({ projectPageHost, ...props }: WebViewHostProps) {
  const flags = useShellStudioFlags();
  const active = useWebStudioShell((s) => s.active);
  const setView = useWebStudioShell((s) => s.setView);
  useStudioRootAttributes(flags.shell === true);
  usePublishStudioViewMenu(flags.shell === true ? openStudio : null);
  const isFlagOn = useShellFlagLookup();
  useWebStudioCommands({ available: flags.shell === true, studioActive: active, isFlagOn, openStudio });

  useEffect(() => {
    setWebStudioAvailable(flags.shell === true);
  }, [flags.shell]);

  // D63: a terminal handed off from another computer's Agents row opens once on arrival. Parent effects run
  // after the view's own, so its open-terminal listener is already attached.
  useEffect(() => { consumeAgentTerminalHandoff(); }, []);

  useEffect(() => {
    if (flags.shell !== true || active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.metaKey && event.code === "Digit3") {
        event.preventDefault();
        setView("studio");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flags.shell, active, setView]);

  if (flags.shell === true && active) {
    return (
      <WebStudio
        chat={props.chat}
        projectPageHost={projectPageHost}
        onOpenCommandPalette={props.onOpenCommandPalette}
        onViewChange={setView}
        launchAppPath={props.launchAppPath}
        sharedTerminalScopeId={props.sharedTerminalScopeId}
        cacheScope={props.cacheScope}
        sessionId={props.sessionId}
      />
    );
  }
  return (
    <StudioViewMenuContext.Provider value={flags.shell === true ? openStudio : null}>
      <Desktop {...props} />
    </StudioViewMenuContext.Provider>
  );
}
