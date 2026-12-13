"use client";

import type { ComponentProps } from "react";
import { useEffect } from "react";
import type { WebStudioSpaceSession } from "./use-web-studio-owner-spaces";
import { ManagedWebStudioBinding } from "@/components/settings/sections/WebComputerBindingProvider";
import { Desktop } from "@/components/Desktop";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { setWebStudioAvailable } from "@/lib/web-desktop-app-launch";
import { WebStudio } from "./WebStudio";
import { useShellFlagLookup, useShellStudioFlags } from "./use-shell-studio-flags";
import { useWebNewRabbitLauncher } from "./new-rabbit";

/**
 * Web Desktop / Web Canvas or Studio (R14). `Desktop.tsx` is not edited: when Studio is active this host
 * renders `WebStudio` instead. Flags off (or flipped off mid-session) → Desktop, prefs kept.
 */
export function WebViewHost({ computerOwnerId, computerGatewayUrl, ...props }: ComponentProps<typeof Desktop> & {
  computerOwnerId?: string | null;
  computerGatewayUrl?: string;
}) {
  const flags = useShellStudioFlags();
  const isFlagOn = useShellFlagLookup();
  const rabbitsEnabled = isFlagOn("studio_v2_rabbits");
  useWebNewRabbitLauncher(props.chat, flags.shell === true && rabbitsEnabled);
  const active = useWebStudioShell((s) => s.active);
  const setView = useWebStudioShell((s) => s.setView);

  useEffect(() => {
    setWebStudioAvailable(flags.shell === true);
  }, [flags.shell]);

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
  return <Desktop {...props} />;
}
