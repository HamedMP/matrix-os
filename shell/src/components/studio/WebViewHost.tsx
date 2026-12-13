"use client";

import type { ComponentProps } from "react";
import { useCallback, useEffect } from "react";
import { STORE_STUDIO_FLAG } from "@matrix-os/ui/store";
import { StudioViewMenuContext, usePublishStudioViewMenu, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { Desktop } from "@/components/Desktop";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { setWebStudioAvailable } from "@/lib/web-desktop-app-launch";
import { WebStudio } from "./WebStudio";
import { useShellFlagLookup, useShellStudioFlags, useWebStoreGatewayFlag, WebStoreFlagContext } from "./use-shell-studio-flags";
import { useWebStudioCommands } from "@/hooks/useWebStudioCommands";
import { AgentChatProvider } from "../agents/web-agent-chat";
import { consumeAgentTerminalHandoff } from "@/lib/agent-terminal-open";

const openStudio = () => useWebStudioShell.getState().setView("studio");

/**
 * Web Desktop / Web Canvas or Studio (R14). `Desktop.tsx` is not edited: when Studio is active this host
 * renders `WebStudio` instead. Flags off (or flipped off mid-session) → Desktop, prefs kept.
 */
export function WebViewHost(props: ComponentProps<typeof Desktop>) {
  const storeEnabled = useWebStoreGatewayFlag(props.cacheScope?.storageKey, props.sessionId);
  return (
    <WebStoreFlagContext.Provider value={storeEnabled}>
      <AgentChatProvider chat={props.chat}><WebViewHostBody {...props} /></AgentChatProvider>
    </WebStoreFlagContext.Provider>
  );
}

function WebViewHostBody(props: ComponentProps<typeof Desktop>) {
  const flags = useShellStudioFlags();
  const active = useWebStudioShell((s) => s.active);
  const setView = useWebStudioShell((s) => s.setView);
  useStudioRootAttributes(flags.shell === true);
  usePublishStudioViewMenu(flags.shell === true ? openStudio : null);
  const isFlagOn = useShellFlagLookup();
  const studioPaletteFlagOn = useCallback((flag: string) => (flag !== STORE_STUDIO_FLAG || active) && isFlagOn(flag), [active, isFlagOn]);
  useWebStudioCommands({ available: flags.shell === true, studioActive: active, isFlagOn: studioPaletteFlagOn, openStudio });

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
      <Desktop {...props} deferStoreLink={active && flags.shell === null} />
    </StudioViewMenuContext.Provider>
  );
}
