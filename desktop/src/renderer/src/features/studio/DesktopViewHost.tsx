import { BRAIN_BUILTIN_PATH, BRAIN_STUDIO_FLAG } from "@matrix-os/ui/brain-studio";
import { useEffect } from "react";
import NativeDesktopShell from "../desktop-shell/NativeDesktopShell";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useLegacyTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { useTabs } from "../../stores/tabs";
import { DesktopComputerBindingProvider } from "../settings/DesktopComputerBindingProvider";
import { DesktopStudioRoot } from "./DesktopStudioRoot";
import { useDesktopFlagLookup, useDesktopStudioGate } from "./use-desktop-studio-flags";

/**
 * Chooses Desktop/Canvas or Studio (R14). Studio shows only while studio_v2 AND studio_v2_shell are
 * on; turning a flag off mid-session falls back to Desktop and keeps the prefs for re-enable.
 */
export default function DesktopViewHost({ overlayOpen }: { overlayOpen: boolean }) {
  // The shared gate (one subscription for the renderer, published by DesktopStudioFlagsBridge).
  const flags = { shell: useDesktopStudioGate((s) => s.shell) };
  const isFlagOn = useDesktopFlagLookup();
  const hasBrain = useTabs((s) => s.tabs.some((tab) => tab.studioRef?.kind === "builtin" && tab.studioRef.path === BRAIN_BUILTIN_PATH));
  const active = useStudioShell((s) => s.active);
  const hydrated = useStudioShell((s) => s.hydrated);
  const setView = useStudioShell((s) => s.setView);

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

  const studio = flags.shell === true && hydrated && active;
  useLegacyTerminalAgentEvents(!studio);
  const brainAvailable = flags.shell === true && isFlagOn(BRAIN_STUDIO_FLAG);
  if (studio) return <DesktopStudioRoot onViewChange={setView} overlayOpen={overlayOpen} />;
  return <DesktopComputerBindingProvider enabled={hasBrain && brainAvailable}>
    <NativeDesktopShell overlayOpen={overlayOpen} />
  </DesktopComputerBindingProvider>;
}
