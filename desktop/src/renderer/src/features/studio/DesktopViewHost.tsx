import { useEffect } from "react";
import { HerCompletionOverlayHost } from "@matrix-os/ui/brain-onboarding";
import { StudioViewMenuContext, usePublishStudioViewMenu, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { useDesktopCompletionDestination } from "../../lib/desktop-completion-destination";
import { useFirstRun } from "../first-run/first-run-store";
import NativeDesktopShell from "../desktop-shell/NativeDesktopShell";
import { useClientViewMode, useStudioShell } from "../../stores/studio/studio-shell";
import { DesktopStudioRoot } from "./DesktopStudioRoot";
import { useDesktopStudioGate } from "./use-desktop-studio-flags";
import { wireDesktopOpenFolderLinks } from "./desktop-folder-open";

const openStudio = () => useStudioShell.getState().setView("studio");

/**
 * Chooses Desktop/Canvas or Studio (R14). Studio shows only while studio_v2 AND studio_v2_shell are
 * on; turning a flag off mid-session falls back to Desktop and keeps the prefs for re-enable.
 */
export default function DesktopViewHost({ overlayOpen }: { overlayOpen: boolean }) {
  const completion = useDesktopCompletionDestination();
  // The shared gate (one subscription for the renderer, published by DesktopStudioFlagsBridge).
  const studioAvailable = useDesktopStudioGate((s) => s.shell === true);
  const currentView = useClientViewMode(studioAvailable);
  const setView = useStudioShell((s) => s.setView);
  useStudioRootAttributes(studioAvailable);
  useEffect(() => {
    if (studioAvailable && !useFirstRun.getState().hydrated) void useFirstRun.getState().load();
  }, [studioAvailable]);
  // The Desktop view menu renders in NavigationHeader, outside this tree.
  usePublishStudioViewMenu(studioAvailable ? openStudio : null);
  useEffect(() => studioAvailable ? wireDesktopOpenFolderLinks() : undefined, [studioAvailable]);

  useEffect(() => {
    void useStudioShell.getState().load();
    const flush = () => useStudioShell.getState().flush();
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", flush);
    };
  }, []);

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

  return (
    <HerCompletionOverlayHost {...completion}>
      {currentView === "studio" ? <DesktopStudioRoot onViewChange={setView} overlayOpen={overlayOpen} /> : (
        <StudioViewMenuContext.Provider value={studioAvailable ? openStudio : null}>
          <NativeDesktopShell overlayOpen={overlayOpen} />
        </StudioViewMenuContext.Provider>
      )}
    </HerCompletionOverlayHost>
  );
}
