"use client";

import type { ComponentProps } from "react";
import { useEffect } from "react";
import { Desktop } from "@/components/Desktop";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { setWebStudioAvailable } from "@/lib/web-desktop-app-launch";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { WebStudio } from "./WebStudio";
import { useShellStudioFlags } from "./use-shell-studio-flags";

/**
 * Web Desktop / Web Canvas or Studio (R14). `Desktop.tsx` is not edited: when Studio is active this host
 * renders `WebStudio` instead. Flags off (or flipped off mid-session) → Desktop, prefs kept.
 */
/** Shown in every view: switching would unmount the setup Terminal and end what it runs. */
function SetupRunningDialog() {
  const pendingView = useWebStudioShell((s) => s.pendingView);
  const setView = useWebStudioShell((s) => s.setView);
  const cancel = useWebStudioShell((s) => s.cancelPendingView);
  return (
    <Dialog open={pendingView !== null} onOpenChange={(open) => { if (!open) cancel(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Setup is still running</DialogTitle>
          <DialogDescription>Switching views closes the setup Terminal and stops what it is running. Stay to let it finish.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={cancel}>Stay</Button>
          <Button variant="destructive" onClick={() => { if (pendingView) setView(pendingView, { force: true }); }}>Switch anyway</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WebViewHost(props: ComponentProps<typeof Desktop>) {
  const flags = useShellStudioFlags();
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
    return (
      <>
        <WebStudio
          chat={props.chat}
          onOpenCommandPalette={props.onOpenCommandPalette}
          onViewChange={setView}
          launchAppPath={props.launchAppPath}
          sharedTerminalScopeId={props.sharedTerminalScopeId}
          cacheScope={props.cacheScope}
          sessionId={props.sessionId}
        />
        <SetupRunningDialog />
      </>
    );
  }
  return <><Desktop {...props} /><SetupRunningDialog /></>;
}
