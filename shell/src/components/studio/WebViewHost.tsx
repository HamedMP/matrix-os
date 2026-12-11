"use client";

import type { ComponentProps } from "react";
import { useCallback, useEffect } from "react";
import { HerCompletionOverlayHost } from "@matrix-os/ui/brain-onboarding";
import { BRAIN_STUDIO_FLAG } from "@matrix-os/ui/brain-studio";
import { StudioViewMenuContext, usePublishStudioViewMenu, useStudioDesktopDestination, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { Desktop } from "@/components/Desktop";
import { getGatewayUrl } from "@/lib/gateway";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { setWebStudioAvailable } from "@/lib/web-desktop-app-launch";
import { WebStudio } from "./WebStudio";
import { shellRegistryFlagLookup, useShellFlagLookup, useShellStudioFlags } from "./use-shell-studio-flags";
import { useWebStudioCommands } from "@/hooks/useWebStudioCommands";
import { AgentChatProvider } from "../agents/web-agent-chat";
import { consumeAgentTerminalHandoff } from "@/lib/agent-terminal-open";
import { openWebBrainAsk } from "../brain/open-web-brain-ask";

const openStudio = () => useWebStudioShell.getState().setView("studio");

type WebViewHostProps = ComponentProps<typeof Desktop> & { isOwnerSessionCurrent?: () => boolean };

/**
 * Web Desktop / Web Canvas or Studio (R14). `Desktop.tsx` is not edited: when Studio is active this host
 * renders `WebStudio` instead. Flags off (or flipped off mid-session) → Desktop, prefs kept.
 */
export function WebViewHost({ isOwnerSessionCurrent, ...props }: WebViewHostProps) {
  const gateway = getGatewayUrl();
  const ownerSessionKey = isOwnerSessionCurrent && props.sessionId && props.cacheScope?.userId
    ? JSON.stringify([props.cacheScope.userId, props.sessionId, gateway]) : null;
  const isSameSession = useCallback(() => isOwnerSessionCurrent?.() === true && getGatewayUrl() === gateway, [isOwnerSessionCurrent, gateway]);
  const enterDesktop = useCallback(() => {
    if (!isSameSession()) return false;
    useWebStudioShell.getState().setView("desktop");
    return true;
  }, [isSameSession]);
  const { isCurrentOwner, showDesktop } = useStudioDesktopDestination(ownerSessionKey, enterDesktop);
  const isOwnerCurrent = useCallback(() => isCurrentOwner() && isSameSession(), [isCurrentOwner, isSameSession]);
  const showBrainAsk = useCallback(() => {
    if (!isOwnerCurrent() || !useWebStudioShell.getState().available) return false;
    const flags = shellRegistryFlagLookup();
    return flags.isFlagOn("studio_v2_shell") && flags.isFlagOn(BRAIN_STUDIO_FLAG) && openWebBrainAsk();
  }, [isOwnerCurrent]);
  return (
    <HerCompletionOverlayHost ownerSessionKey={ownerSessionKey} isOwnerCurrent={isOwnerCurrent} showDesktop={showDesktop} showBrainAsk={showBrainAsk}>
      <AgentChatProvider chat={props.chat}><WebViewHostBody {...props} /></AgentChatProvider>
    </HerCompletionOverlayHost>
  );
}

function WebViewHostBody(props: ComponentProps<typeof Desktop>) {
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
