import { useCallback, useEffect, useLayoutEffect, type ReactNode } from "react";
import { StudioViewMenuContext, usePublishStudioViewMenu, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { useFirstRun } from "../first-run/first-run-store";
import NativeDesktopShell from "../desktop-shell/NativeDesktopShell";
import { enterDesktopStudio, studioViewOwner, useClientViewMode, useStudioShell, useStudioShellPreferences } from "../../stores/studio/studio-shell";
import { useConnection } from "../../stores/connection";
import { DesktopStudioRoot } from "./DesktopStudioRoot";
import { useDesktopStudioGate } from "./use-desktop-studio-flags";
import { wireDesktopOpenFolderLinks } from "./desktop-folder-open";

/**
 * Chooses Desktop/Canvas or Studio (R14). Studio shows only while studio_v2 AND studio_v2_shell are
 * on and the owner explicitly opens it. Turning a flag off ends that visit.
 */
export default function DesktopViewHost({ overlayOpen, desktopHeader }: { overlayOpen: boolean; desktopHeader?: ReactNode }) {
  // The shared gate (one subscription for the renderer, published by DesktopStudioFlagsBridge).
  const studioAvailable = useDesktopStudioGate((s) => s.shell === true);
  const owner = useConnection(studioViewOwner);
  const canOpenStudio = studioAvailable && owner !== null;
  const currentView = useClientViewMode(canOpenStudio);
  const openStudio = useCallback(() => enterDesktopStudio(owner), [owner]);
  const setView = useStudioShell((s) => s.setView);
  useStudioRootAttributes(studioAvailable);
  useLayoutEffect(() => {
    const leave = () => {
      if (useStudioShell.getState().active) useStudioShell.setState({ active: false });
    };
    const stopFlags = useDesktopStudioGate.subscribe(({ shell }) => { if (shell !== true) leave(); });
    const stopOwner = useConnection.subscribe((next, previous) => {
      if (studioViewOwner(next) !== studioViewOwner(previous)) leave();
    });
    return () => { stopFlags(); stopOwner(); leave(); };
  }, []);
  useEffect(() => {
    if (studioAvailable && !useFirstRun.getState().hydrated) void useFirstRun.getState().load();
  }, [studioAvailable]);
  // Publish the ordinary View-picker entry only for the eligible owner.
  usePublishStudioViewMenu(canOpenStudio ? openStudio : null);
  useEffect(() => studioAvailable ? wireDesktopOpenFolderLinks() : undefined, [studioAvailable]);

  useStudioShellPreferences();

  useEffect(() => {
    if (!canOpenStudio || currentView === "studio") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
      if (event.ctrlKey && event.metaKey && event.code === "Digit3" && openStudio()) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canOpenStudio, currentView, openStudio]);

  if (currentView === "studio") return <DesktopStudioRoot onViewChange={setView} overlayOpen={overlayOpen} />;
  return (
    <StudioViewMenuContext.Provider value={canOpenStudio ? openStudio : null}>
      {desktopHeader}
      <NativeDesktopShell overlayOpen={overlayOpen} />
    </StudioViewMenuContext.Provider>
  );
}
