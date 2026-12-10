"use client";

import { useMemo } from "react";
import { BrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { createShellBrainClient } from "./shell-brain-client";

/** App search results open their app as a window, like the launcher does. */
function openApp(slug: string, title: string): void {
  useWindowManager.getState().openWindow(title, `apps/${slug}/index.html`, 0);
}

/** `__brain__` in Web Studio, Desktop and Canvas. */
export default function ShellBrain({ active }: { active?: boolean }) {
  const client = useMemo(() => createShellBrainClient(), []);
  const captureKey = useBrainCaptureRequest();
  const isFlagOn = useShellFlagLookup();
  return (
    <BrainSurface client={client} computerName="this computer" onOpenApp={openApp} openCaptureKey={captureKey}
      companySampleAvailable={active !== undefined && isFlagOn("brain_company")}
      studioActive={active} memoryAvailable={active !== undefined && isFlagOn("studio_v2_chat")} />
  );
}
