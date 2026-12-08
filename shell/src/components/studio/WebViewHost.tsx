"use client";

import type { ComponentProps } from "react";
import { useEffect } from "react";
import { StudioViewMenuContext, usePublishStudioViewMenu, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { Desktop } from "@/components/Desktop";
import { useCommandStore } from "@/stores/commands";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { setWebStudioAvailable } from "@/lib/web-desktop-app-launch";
import { WebStudio } from "./WebStudio";
import { useShellFlagLookup, useShellStudioFlags } from "./use-shell-studio-flags";
import { useWebStudioCommandMirror } from "./use-web-studio-command-mirror";

const openStudio = () => useWebStudioShell.getState().setView("studio");

/**
 * Web Desktop / Web Canvas or Studio (R14). `Desktop.tsx` is not edited: when Studio is active this host
 * renders `WebStudio` instead. Flags off (or flipped off mid-session) → Desktop, prefs kept.
 */
export function WebViewHost(props: ComponentProps<typeof Desktop>) {
  const flags = useShellStudioFlags();
  const active = useWebStudioShell((s) => s.active);
  const setView = useWebStudioShell((s) => s.setView);
  useStudioRootAttributes(flags.shell === true);
  usePublishStudioViewMenu(flags.shell === true ? openStudio : null);
  const isFlagOn = useShellFlagLookup();
  useWebStudioCommandMirror(flags.shell === true, isFlagOn);

  useEffect(() => {
    setWebStudioAvailable(flags.shell === true);
  }, [flags.shell]);

  useEffect(() => {
    if (flags.shell !== true || active) return;
    const { register, unregister } = useCommandStore.getState();
    const commandId = "view:studio";
    register([{ id: commandId, label: "Switch to Studio", group: "View", keywords: ["studio", "view"], execute: openStudio }]);
    return () => unregister([commandId]);
  }, [flags.shell, active]);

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
