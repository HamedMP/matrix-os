"use client";

import type { ComponentProps } from "react";
import { useEffect } from "react";
import { Desktop } from "@/components/Desktop";
import { takeNoSavedViewChoice, useWebStudioShell } from "@/stores/studio/studio-shell";
import { setWebStudioAvailable } from "@/lib/web-desktop-app-launch";
import { WebStudio } from "./WebStudio";
import { useShellStudioFlags } from "./use-shell-studio-flags";
import { useCommandStore } from "@/stores/commands";

const STUDIO_COMMAND_ID = "view:studio";

/**
 * Web Desktop / Web Canvas or Studio (R14). `Desktop.tsx` is not edited: when Studio is active this host
 * renders `WebStudio` instead. Flags off (or flipped off mid-session) → Desktop, prefs kept.
 */
export function WebViewHost(props: ComponentProps<typeof Desktop>) {
  const flags = useShellStudioFlags();
  const active = useWebStudioShell((s) => s.active);
  const setView = useWebStudioShell((s) => s.setView);

  useEffect(() => {
    setWebStudioAvailable(flags.shell === true);
  }, [flags.shell]);

  // New Studio v2 users land in Studio (Hamed, 2026-12-08): flags on and no saved view choice. A saved choice
  // is kept; flags off never opens Studio.
  useEffect(() => {
    if (flags.shell === true && takeNoSavedViewChoice() && !useWebStudioShell.getState().active) setView("studio");
  }, [flags.shell, setView]);

  // ⌘K "Studio" from Web Desktop and Web Canvas (bugs/visual-desktop-topbar-view-switcher.md).
  useEffect(() => {
    if (flags.shell !== true || active) return;
    const { register, unregister } = useCommandStore.getState();
    register([{ id: STUDIO_COMMAND_ID, label: "Switch to Studio", group: "View", shortcut: "Ctrl+Cmd+3", keywords: ["studio", "view"], execute: () => setView("studio") }]);
    return () => unregister([STUDIO_COMMAND_ID]);
  }, [flags.shell, active, setView]);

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
  return <Desktop {...props} />;
}
