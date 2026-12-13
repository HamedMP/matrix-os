"use client";

import type { ComponentProps } from "react";
import { useEffect, useLayoutEffect } from "react";
import type { WebStudioSpaceSession } from "./use-web-studio-owner-spaces";
import { ManagedWebStudioBinding } from "@/components/settings/sections/WebComputerBindingProvider";
import { Desktop } from "@/components/Desktop";
import { useWebStudioShell, useWebStudioView } from "@/stores/studio/studio-shell";
import { WebStudio } from "./WebStudio";
import { useShellFlagLookup, useShellStudioFlags } from "./use-shell-studio-flags";
import { useWebNewRabbitLauncher } from "./new-rabbit";

/** Web Desktop and Canvas are the startup views. Open Studio through the View menu or shortcut. */
export function WebViewHost({ computerOwnerId, computerGatewayUrl, ...props }: Omit<ComponentProps<typeof Desktop>, "onOpenStudio"> & {
  computerOwnerId?: string | null;
  computerGatewayUrl?: string;
}) {
  const flags = useShellStudioFlags();
  const isFlagOn = useShellFlagLookup();
  const rabbitsEnabled = isFlagOn("studio_v2_rabbits");
  useWebNewRabbitLauncher(props.chat, flags.shell === true && rabbitsEnabled);
  const availableScope = flags.shell === true ? JSON.stringify([
    computerOwnerId ?? props.cacheScope?.userId ?? null,
    props.sessionId ?? null,
    computerGatewayUrl ?? null,
    props.cacheScope?.runtimeScope ?? null,
  ]) : null;
  const active = useWebStudioView((state) => state.active && state.scope === availableScope);
  const setView = useWebStudioShell((state) => state.setView);

  useLayoutEffect(() => {
    const { setScope } = useWebStudioView.getState();
    setScope(availableScope);
    return () => setScope(null);
  }, [availableScope]);

  useEffect(() => {
    if (availableScope === null || active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.shiftKey) return;
      if (event.ctrlKey && event.metaKey && event.code === "Digit3") {
        event.preventDefault();
        useWebStudioView.getState().enter(availableScope);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [availableScope, active]);

  if (active) {
    const renderStudio = (ownerSpaceSession?: WebStudioSpaceSession) => (
      <WebStudio
        chat={props.chat}
        ownerSpaceSession={ownerSpaceSession}
        onOpenCommandPalette={props.onOpenCommandPalette}
        onViewChange={setView}
        launchAppPath={props.launchAppPath}
        sharedTerminalScopeId={props.sharedTerminalScopeId}
        cacheScope={props.cacheScope}
        sessionId={props.sessionId}
      />
    );
    return computerOwnerId && props.sessionId && computerGatewayUrl
      ? <ManagedWebStudioBinding ownerId={computerOwnerId} sessionId={props.sessionId} gatewayUrl={computerGatewayUrl}>{(session) => renderStudio({ ownerId: computerOwnerId, session })}</ManagedWebStudioBinding>
      : renderStudio();
  }
  return <Desktop {...props} onOpenStudio={availableScope === null ? undefined : () => useWebStudioView.getState().enter(availableScope)} />;
}
