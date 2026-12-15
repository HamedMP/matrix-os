import { BRAIN_BUILTIN_PATH, BRAIN_STUDIO_FLAG } from "@matrix-os/ui/brain-studio";
import { useEffect, useLayoutEffect } from "react";
import NativeDesktopShell from "../desktop-shell/NativeDesktopShell";
import { enterDesktopStudio, studioViewOwner, useStudioShell } from "../../stores/studio/studio-shell";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { useLegacyTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { DesktopComputerBindingProvider } from "../settings/DesktopComputerBindingProvider";
import { DesktopStudioRoot } from "./DesktopStudioRoot";
import { useDesktopFlagLookup, useDesktopStudioGate } from "./use-desktop-studio-flags";

/**
 * Chooses Desktop/Canvas or Studio (R14). Studio shows only while studio_v2 AND studio_v2_shell are
 * on and the owner explicitly opens it. Turning a flag off ends that visit.
 */
export default function DesktopViewHost({ overlayOpen }: { overlayOpen: boolean }) {
  // The shared gate (one subscription for the renderer, published by DesktopStudioFlagsBridge).
  const shellAvailable = useDesktopStudioGate((s) => s.shell) === true;
  const owner = useConnection(studioViewOwner);
  const isFlagOn = useDesktopFlagLookup();
  const hasBrain = useTabs((s) => s.tabs.some((tab) => tab.studioRef?.kind === "builtin" && tab.studioRef.path === BRAIN_BUILTIN_PATH));
  const active = useStudioShell((s) => s.active);
  const hydrated = useStudioShell((s) => s.hydrated);
  const setView = useStudioShell((s) => s.setView);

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
    if (!shellAvailable || !owner || active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
      if (event.ctrlKey && event.metaKey && event.code === "Digit3" && enterDesktopStudio(owner)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shellAvailable, owner, active]);

  const studio = Boolean(shellAvailable && owner && hydrated && active);
  useLegacyTerminalAgentEvents(!studio);
  const brainAvailable = shellAvailable && isFlagOn(BRAIN_STUDIO_FLAG);
  if (studio) return <DesktopStudioRoot onViewChange={setView} overlayOpen={overlayOpen} />;
  return <DesktopComputerBindingProvider enabled={hasBrain && brainAvailable}>
    <NativeDesktopShell overlayOpen={overlayOpen} />
  </DesktopComputerBindingProvider>;
}
