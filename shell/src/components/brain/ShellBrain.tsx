"use client";

import { useContext, useMemo } from "react";
import { BoundBrainSurface, BrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { createShellBrainClient } from "./shell-brain-client";
import { WebBrainComputerContext } from "./web-brain-computer-context";

/** App search results open their app as a window, like the launcher does. */
function openApp(slug: string, title: string): void {
  useWindowManager.getState().openWindow(title, `apps/${slug}/index.html`, 0);
}

/** `__brain__` in Web Studio, Desktop and Canvas. */
export default function ShellBrain({ active }: { active?: boolean }) {
  const captureKey = useBrainCaptureRequest();
  const isFlagOn = useShellFlagLookup();
  const explicitComputer = useContext(WebBrainComputerContext);
  if (active === undefined) return <StandaloneBrain captureKey={captureKey} />;
  // Launcher windows use the document runtime, so only offer that action for its vault.
  return <BoundBrainSurface onOpenApp={explicitComputer === undefined ? openApp : undefined}
    openCaptureKey={captureKey} studioActive={active} memoryAvailable={isFlagOn("studio_v2_chat")} />;
}

function StandaloneBrain({ captureKey }: { captureKey: string | null }) {
  const client = useMemo(() => createShellBrainClient(), []);
  return <BrainSurface client={client} computerName="this computer" onOpenApp={openApp} openCaptureKey={captureKey} />;
}
