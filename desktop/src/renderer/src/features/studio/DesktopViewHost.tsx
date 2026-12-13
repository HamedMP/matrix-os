import { useEffect, type ReactNode } from "react";
import { StudioViewMenuContext, usePublishStudioViewMenu, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { useFirstRun } from "../first-run/first-run-store";
import NativeDesktopShell from "../desktop-shell/NativeDesktopShell";
import { useClientViewMode, useStudioShell, useStudioShellPreferences } from "../../stores/studio/studio-shell";
import { DesktopStudioRoot } from "./DesktopStudioRoot";
import { useDesktopStudioGate } from "./use-desktop-studio-flags";
import { wireDesktopOpenFolderLinks } from "./desktop-folder-open";

const openStudio = () => useStudioShell.getState().setView("studio");

/**
 * Chooses Desktop/Canvas or Studio (R14). Studio shows only while studio_v2 AND studio_v2_shell are
 * on; turning a flag off mid-session falls back to Desktop and keeps the prefs for re-enable.
 */
export default function DesktopViewHost({ overlayOpen, desktopHeader }: { overlayOpen: boolean; desktopHeader?: ReactNode }) {
  // The shared gate (one subscription for the renderer, published by DesktopStudioFlagsBridge).
  const studioAvailable = useDesktopStudioGate((s) => s.shell === true);
  const currentView = useClientViewMode(studioAvailable);
  const setView = useStudioShell((s) => s.setView);
  useStudioRootAttributes(studioAvailable);
  useEffect(() => {
    if (studioAvailable && !useFirstRun.getState().hydrated) void useFirstRun.getState().load();
  }, [studioAvailable]);
  // Publish for other consumers. Desktop chrome belongs to the non-Studio branch only.
  usePublishStudioViewMenu(studioAvailable ? openStudio : null);
  useEffect(() => studioAvailable ? wireDesktopOpenFolderLinks() : undefined, [studioAvailable]);

  useStudioShellPreferences();

  useEffect(() => {
    if (!studioAvailable || currentView === "studio") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.metaKey && event.code === "Digit3") {
        event.preventDefault();
        setView("studio");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [studioAvailable, currentView, setView]);

  if (currentView === "studio") return <DesktopStudioRoot onViewChange={setView} overlayOpen={overlayOpen} />;
  return (
    <StudioViewMenuContext.Provider value={studioAvailable ? openStudio : null}>
      {desktopHeader}
      <NativeDesktopShell overlayOpen={overlayOpen} />
    </StudioViewMenuContext.Provider>
  );
}
