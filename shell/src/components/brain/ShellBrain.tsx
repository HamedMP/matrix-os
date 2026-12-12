"use client";

import { useMemo } from "react";
import { BoundBrainSurface, BrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { createShellBrainClient } from "./shell-brain-client";

/** App search results open their app as a window, like the launcher does. */
function openApp(slug: string, title: string): void {
  useWindowManager.getState().openWindow(title, `apps/${slug}/index.html`, 0);
}

/** `__brain__` in Web Studio, Desktop and Canvas. */
export default function ShellBrain({ active }: { active?: boolean }) {
  const captureKey = useBrainCaptureRequest();
  const isFlagOn = useShellFlagLookup();
  if (active === undefined) return <StandaloneBrain captureKey={captureKey} />;
  return <BoundBrainSurface onOpenApp={openApp} openCaptureKey={captureKey} studioActive={active} memoryAvailable={isFlagOn("studio_v2_chat")} />;
}

function StandaloneBrain({ captureKey }: { captureKey: string | null }) {
  const client = useMemo(() => createShellBrainClient(), []);
  return <BrainSurface client={client} computerName="this computer" onOpenApp={openApp} openCaptureKey={captureKey} />;
}
