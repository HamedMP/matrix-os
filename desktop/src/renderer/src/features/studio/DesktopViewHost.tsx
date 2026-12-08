import { useEffect } from "react";
import NativeDesktopShell from "../desktop-shell/NativeDesktopShell";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { DesktopStudioRoot } from "./DesktopStudioRoot";
import { useDesktopStudioGate } from "./use-desktop-studio-flags";

/**
 * Chooses Desktop/Canvas or Studio (R14). Studio shows only while studio_v2 AND studio_v2_shell are
 * on; turning a flag off mid-session falls back to Desktop and keeps the prefs for re-enable.
 */
export default function DesktopViewHost({ overlayOpen }: { overlayOpen: boolean }) {
  // The shared gate (one subscription for the renderer, published by DesktopStudioFlagsBridge).
  const flags = { shell: useDesktopStudioGate((s) => s.shell) };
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

  // New Studio v2 users land in Studio (Hamed, 2026-12-08): flags on and no saved view choice. A saved choice
  // is kept; flags off never opens Studio.
  const noSavedChoice = useStudioShell((s) => s.noSavedChoice);
  useEffect(() => {
    if (flags.shell === true && hydrated && noSavedChoice && !active) setView("studio");
  }, [flags.shell, hydrated, noSavedChoice, active, setView]);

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

  if (flags.shell === true && hydrated && active) return <DesktopStudioRoot onViewChange={setView} overlayOpen={overlayOpen} />;
  return <NativeDesktopShell overlayOpen={overlayOpen} />;
}
